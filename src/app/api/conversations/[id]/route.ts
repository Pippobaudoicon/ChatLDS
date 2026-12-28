import { getViewer } from "@/lib/auth/guest";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, messages } from "@/lib/db/schema";
import {
  badRequestFromZod,
  updateConversationSchema,
  uuidSchema,
} from "@/lib/api/validation";
import { isChatGenerationStale } from "@/lib/chat/generation";
import { withoutNotifyToken } from "@/lib/chat/turn-store";
import { votesOn } from "@/lib/chat/feedback";
import { safeError } from "@/lib/safe-error";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

async function getOwnedConversation(id: string, userId: string) {
  if (!uuidSchema.safeParse(id).success) return null;

  const db = getDb();
  return (
    (await db.query.conversations.findFirst({
      where: and(
        eq(conversations.id, id),
        eq(conversations.clerkUserId, userId)
      ),
    })) ?? null
  );
}

// GET /api/conversations/[id] — full conversation with all messages
export async function GET(req: Request, { params }: Params) {
  const { userId } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  let convo = await getOwnedConversation(id, userId);
  if (!convo) return new Response("Not Found", { status: 404 });

  if (
    isChatGenerationStale(
      convo.generationStatus,
      convo.generationStartedAt,
      Date.now(),
      convo.activeTurnId === null
    )
  ) {
    const db = getDb();
    const staleTurnId = convo.activeTurnId;
    const [recovered] = await db
      .update(conversations)
      .set({
        generationStatus: "error",
        activeTurnId: null,
        activeStreamId: null,
        generationStartedAt: null,
        notifyToken: null,
      })
      .where(
        and(
          eq(conversations.id, convo.id),
          eq(conversations.clerkUserId, userId),
          eq(conversations.generationStatus, "streaming"),
          staleTurnId === null
            ? isNull(conversations.activeTurnId)
            : eq(conversations.activeTurnId, staleTurnId)
        )
      )
      .returning();
    if (recovered) {
      convo = recovered;
    } else {
      const currentConversation = await getOwnedConversation(id, userId);
      if (!currentConversation) return new Response("Not Found", { status: 404 });
      convo = currentConversation;
    }
  }

  if (new URL(req.url).searchParams.get("status") === "1") {
    return Response.json(
      {
        id: convo.id,
        generationStatus: convo.generationStatus,
        updatedAt: convo.updatedAt,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const db = getDb();
  const msgs = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, convo.id))
    .orderBy(asc(messages.createdAt), asc(messages.id));
  const votes = await votesOn(convo.id, userId);

  // `feedback` only on the answers this user voted on: the apps show the thumb again.
  return Response.json({
    ...withoutNotifyToken(convo),
    messages: msgs.map((m) => ({ ...m, feedback: votes.get(m.id)?.value })),
  });
}

// PATCH /api/conversations/[id] — rename and/or change the response-style
// override.
export async function PATCH(req: Request, { params }: Params) {
  const { userId } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const parsed = updateConversationSchema.safeParse(
    await req.json().catch(() => null)
  );
  if (!parsed.success) return badRequestFromZod(parsed.error);

  const convo = await getOwnedConversation(id, userId);
  if (!convo) return new Response("Not Found", { status: 404 });

  const { title, responseStyle } = parsed.data;
  const patch: { title?: string; responseStyle?: string; updatedAt: Date } = {
    updatedAt: new Date(),
  };
  if (title !== undefined) patch.title = title.slice(0, 200);
  if (responseStyle !== undefined) patch.responseStyle = responseStyle;

  const db = getDb();
  const [updated] = await db
    .update(conversations)
    .set(patch)
    .where(eq(conversations.id, convo.id))
    .returning()
    .catch((error) => {
      throw safeError("conversation update", error);
    });

  return Response.json(withoutNotifyToken(updated));
}

// DELETE /api/conversations/[id] — delete conversation + messages (cascade)
export async function DELETE(_: Request, { params }: Params) {
  const { userId } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const convo = await getOwnedConversation(id, userId);
  if (!convo) return new Response("Not Found", { status: 404 });

  const db = getDb();
  await db.delete(conversations).where(eq(conversations.id, convo.id));

  return new Response(null, { status: 204 });
}
