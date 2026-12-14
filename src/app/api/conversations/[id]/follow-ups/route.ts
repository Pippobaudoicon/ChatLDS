import { getViewer } from "@/lib/auth/guest";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, messages } from "@/lib/db/schema";
import { uuidSchema } from "@/lib/api/validation";
import { generateFollowUps } from "@/lib/chat/follow-ups";
import { getUserPreferences } from "@/lib/db/user-settings";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

// POST /api/conversations/[id]/follow-ups — suggested next questions for the
// conversation's latest answer. Generated once per answer and stored in its
// details (`followUps`), so repeat calls return the stored list without a model
// call; the model cost is therefore bounded by the chat quota.
export async function POST(_req: Request, { params }: Params) {
  const { userId } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) return new Response("Not Found", { status: 404 });

  const db = getDb();
  const convo = await db.query.conversations.findFirst({
    columns: { id: true, generationStatus: true },
    where: and(eq(conversations.id, id), eq(conversations.clerkUserId, userId)),
  });
  if (!convo) return new Response("Not Found", { status: 404 });
  if (convo.generationStatus === "streaming") {
    return new Response("A response is still being generated", { status: 409 });
  }

  // The latest answer and question, plus a few earlier turns so the
  // suggestions stay on the conversation's topic.
  const latest = await db
    .select({
      id: messages.id,
      role: messages.role,
      content: messages.content,
      sourcesJson: messages.sourcesJson,
      detailsJson: messages.detailsJson,
    })
    .from(messages)
    .where(eq(messages.conversationId, convo.id))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(6);
  const [answer, question] = latest;

  if (answer?.role !== "assistant" || question?.role !== "user" || !answer.content.trim()) {
    return Response.json({ messageId: answer?.id ?? null, followUps: [] });
  }

  const stored = answer.detailsJson?.followUps;
  if (Array.isArray(stored)) {
    return Response.json({ messageId: answer.id, followUps: stored });
  }

  // No model call without the art. 9 consent: the free follow-up model's
  // provider may keep prompts.
  if (!(await getUserPreferences(userId)).sensitiveDataConsent) {
    return Response.json({ messageId: answer.id, followUps: [] });
  }

  const followUps = await generateFollowUps({
    question: question.content,
    answer: answer.content,
    history: latest
      .slice(2)
      .reverse()
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
    sources: answer.sourcesJson ?? [],
  });
  if (followUps.length > 0) {
    // Merge into the stored details; skip if the answer was regenerated meanwhile.
    await db
      .update(messages)
      .set({
        detailsJson: sql`coalesce(${messages.detailsJson}, '{}'::jsonb) || ${JSON.stringify({ followUps })}::jsonb`,
      })
      .where(and(eq(messages.id, answer.id), eq(messages.content, answer.content)));
  }

  return Response.json({ messageId: answer.id, followUps });
}
