import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { getDb } from "@/lib/db";
import { conversations, messageFeedback, messages } from "@/lib/db/schema";
import type { feedbackRequestSchema } from "@/lib/api/validation";
import { recordFeedbackMemory } from "@/lib/memory/conversation-memory";
import { safeError } from "@/lib/safe-error";

const hasStreamId = (streamMessageId: string) =>
  sql`${messages.detailsJson}->>'streamMessageId' = ${streamMessageId}`;

/** The stored answer's id, as a subquery: at most one row, so it never fails the statement around it. */
const storedAnswerId = (conversationId: string, streamMessageId: string) =>
  sql<number>`(${getDb()
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.role, "assistant"), hasStreamId(streamMessageId)))
    .limit(1)})`;

/**
 * Points the votes sent before the answer was stored at it. Run in the batch that
 * saves the answer, after the message write.
 */
export function attachEarlyVotes(conversationId: string, streamMessageId: string, messageId?: number) {
  return getDb()
    .update(messageFeedback)
    .set({ assistantMessageId: messageId ?? storedAnswerId(conversationId, streamMessageId) })
    .where(
      and(
        eq(messageFeedback.conversationId, conversationId),
        eq(messageFeedback.clientMessageId, streamMessageId),
        isNull(messageFeedback.assistantMessageId)
      )
    );
}

/** POST /api/feedback after its auth, limit and body checks. */
export async function saveFeedback(
  userId: string,
  data: z.infer<typeof feedbackRequestSchema>
): Promise<Response> {
  const {
    conversationId,
    assistantMessageId: rawAssistantMessageId,
    clientMessageId = null,
    feedback,
    comment = null,
    question = null,
    answerText = null,
  } = data;

  const db = getDb();

  const convo = await db.query.conversations.findFirst({
    where: and(eq(conversations.id, conversationId), eq(conversations.clerkUserId, userId)),
  });

  if (!convo) {
    return new Response("Conversation not found", { status: 404 });
  }

  let assistantMessageId: number | null = null;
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
  } else if (clientMessageId) {
    // An answer voted on as it streamed: the client knows the stream's id, not the stored one.
    const assistantMessage = await db.query.messages.findFirst({
      columns: { id: true },
      where: and(
        eq(messages.conversationId, conversationId),
        eq(messages.role, "assistant"),
        hasStreamId(clientMessageId)
      ),
    });
    assistantMessageId = assistantMessage?.id ?? null;
  }

  // The earlier vote on this answer. Not stored yet: the earlier vote with the same stream id.
  const sameAnswer = assistantMessageId
    ? eq(messageFeedback.assistantMessageId, assistantMessageId)
    : clientMessageId
      ? and(isNull(messageFeedback.assistantMessageId), eq(messageFeedback.clientMessageId, clientMessageId))
      : null;

  if (sameAnswer) {
    const existing = await db.query.messageFeedback.findFirst({
      where: and(
        eq(messageFeedback.conversationId, conversationId),
        eq(messageFeedback.clerkUserId, userId),
        sameAnswer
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
          // An older row's copy belongs to the answer voted then.
          sourcesJson: null,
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

  // No copy of the sources: they stay on the rated message, and parallel votes can each insert a row.
  await db
    .insert(messageFeedback)
    .values({
      conversationId,
      // Looked up again here: the answer may have been saved since the lookup above.
      assistantMessageId:
        assistantMessageId ?? (clientMessageId ? storedAnswerId(conversationId, clientMessageId) : null),
      clerkUserId: userId,
      clientMessageId,
      feedback,
      comment,
      question,
      answerText,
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
