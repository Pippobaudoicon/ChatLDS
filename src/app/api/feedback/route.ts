import { getViewer } from "@/lib/auth/guest";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, messageFeedback, messages } from "@/lib/db/schema";
import { badRequestFromZod, feedbackRequestSchema } from "@/lib/api/validation";
import { recordFeedbackMemory } from "@/lib/memory/conversation-memory";
import { limitRoute } from "@/lib/chat/rate-limit";
import { safeError } from "@/lib/safe-error";
import type { SourceChunk } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { userId } = await getViewer();
  if (!userId) {
    return new Response("Unauthorized", { status: 401 });
  }
  const limited = await limitRoute(req, userId, "feedback", { user: 120, guest: 30 });
  if (limited) return limited;
  const parsedBody = feedbackRequestSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsedBody.success) {
    return badRequestFromZod(parsedBody.error);
  }

  const {
    conversationId,
    assistantMessageId: rawAssistantMessageId,
    clientMessageId = null,
    feedback,
    comment = null,
    question = null,
    answerText = null,
  } = parsedBody.data;

  const db = getDb();

  const convo = await db.query.conversations.findFirst({
    where: and(eq(conversations.id, conversationId), eq(conversations.clerkUserId, userId)),
  });

  if (!convo) {
    return new Response("Conversation not found", { status: 404 });
  }

  let assistantMessageId: number | null = null;
  // The answer's sources as the server saved them, never what a client sends.
  let sources: SourceChunk[] | null = null;
  if (rawAssistantMessageId != null) {
    const assistantMessage = await db.query.messages.findFirst({
      where: and(
        eq(messages.id, rawAssistantMessageId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "assistant")
      ),
    });

    if (!assistantMessage) {
      return new Response("Bad Request: assistant message not found", { status: 400 });
    }

    assistantMessageId = rawAssistantMessageId;
    sources = assistantMessage.sourcesJson;
  }

  if (assistantMessageId) {
    const existing = await db.query.messageFeedback.findFirst({
      where: and(
        eq(messageFeedback.conversationId, conversationId),
        eq(messageFeedback.clerkUserId, userId),
        eq(messageFeedback.assistantMessageId, assistantMessageId)
      ),
      orderBy: [desc(messageFeedback.createdAt)],
    });

    if (existing) {
      await db
        .update(messageFeedback)
        .set({
          clientMessageId,
          feedback,
          comment,
          question,
          answerText,
          sourcesJson: sources,
          createdAt: new Date(),
        })
        .where(eq(messageFeedback.id, existing.id))
        .catch((error) => {
          throw safeError("feedback update", error);
        });

      await recordFeedbackMemory({
        clerkUserId: userId,
        feedback,
        comment,
        question,
        answerText,
      });

      return Response.json({ ok: true });
    }
  }

  await db
    .insert(messageFeedback)
    .values({
      conversationId,
      assistantMessageId,
      clerkUserId: userId,
      clientMessageId,
      feedback,
      comment,
      question,
      answerText,
      sourcesJson: sources,
    })
    .catch((error) => {
      throw safeError("feedback insert", error);
    });

  await recordFeedbackMemory({
    clerkUserId: userId,
    feedback,
    comment,
    question,
    answerText,
  });

  return Response.json({ ok: true });
}
