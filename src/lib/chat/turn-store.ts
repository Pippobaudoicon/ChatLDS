import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, type Conversation } from "@/lib/db/schema";
import { errorSummary } from "@/lib/safe-error";
import type { ChatGenerationStatus } from "@/lib/types";

// Conversation generation-state writes made by POST /api/chat. The pure rules
// (active/stale/ownership) live in `generation.ts`.

const ownedConversation = (conversationId: string, userId: string) =>
  and(eq(conversations.id, conversationId), eq(conversations.clerkUserId, userId));

/**
 * The conversation row while `turnId` still owns its generation. Every write a
 * turn makes after its claim is filtered by this, so a turn that lost the claim
 * (or was recovered as stale) changes nothing. Not by user: a guest who signs in
 * during the answer takes the conversation to their account, and it must still be saved.
 */
export function ownedActiveTurn(conversationId: string, turnId: string) {
  return and(
    eq(conversations.id, conversationId),
    eq(conversations.generationStatus, "streaming"),
    eq(conversations.activeTurnId, turnId)
  );
}

/**
 * POST /api/conversations exposes the first turn immediately as an active
 * pending generation (streaming + no activeTurnId). If an early gate rejects
 * /api/chat before it can claim that turn, clear only that pending snapshot;
 * never touch a request that already has a server-owned activeTurnId.
 */
export async function releasePendingInitialTurn(
  conversationId: string | null | undefined,
  persistedUserMessageId: number | null | undefined,
  userId: string
): Promise<void> {
  if (!conversationId || !persistedUserMessageId) return;
  try {
    await getDb()
      .update(conversations)
      .set({
        generationStatus: "error",
        generationStartedAt: null,
        notifyToken: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          ownedConversation(conversationId, userId),
          eq(conversations.generationStatus, "streaming"),
          isNull(conversations.activeTurnId)
        )
      );
  } catch (error) {
    console.error("Failed to release pending initial chat turn", errorSummary(error));
  }
}

/**
 * Moves a stale `streaming` row (same turn as in `conversation`) to `error`,
 * and updates `conversation` to match when the write lands.
 */
export async function recoverStaleGeneration(
  conversation: Conversation,
  userId: string
): Promise<void> {
  const staleTurnId = conversation.activeTurnId;
  const [recoveredConversation] = await getDb()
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
        ownedConversation(conversation.id, userId),
        eq(conversations.generationStatus, "streaming"),
        staleTurnId === null
          ? isNull(conversations.activeTurnId)
          : eq(conversations.activeTurnId, staleTurnId)
      )
    )
    .returning({ id: conversations.id });
  if (recoveredConversation) {
    conversation.generationStatus = "error";
    conversation.activeTurnId = null;
    conversation.activeStreamId = null;
    conversation.generationStartedAt = null;
  }
}

/**
 * Atomic compare-and-set: a pending first turn (streaming + null activeTurnId)
 * or any non-streaming row becomes owned by `turnId`. Returns false when
 * another request holds the generation.
 */
export async function claimGeneration({
  conversationId,
  userId,
  turnId,
  activeStreamId,
  fromPendingInitialTurn,
}: {
  conversationId: string;
  userId: string;
  turnId: string;
  activeStreamId: string | null;
  fromPendingInitialTurn: boolean;
}): Promise<boolean> {
  const [claimedConversation] = await getDb()
    .update(conversations)
    .set({
      generationStatus: "streaming",
      activeTurnId: turnId,
      activeStreamId,
      generationStartedAt: new Date(),
      // A token on a pending first turn was left for this very turn: the row is new.
      ...(fromPendingInitialTurn ? {} : { notifyToken: null }),
      updatedAt: new Date(),
    })
    .where(
      and(
        ownedConversation(conversationId, userId),
        fromPendingInitialTurn
          ? and(
              eq(conversations.generationStatus, "streaming"),
              isNull(conversations.activeTurnId)
            )
          : ne(conversations.generationStatus, "streaming")
      )
    )
    .returning({ id: conversations.id });
  return !!claimedConversation;
}

/** Marks the turn's generation as `error`. Never throws. */
export async function markGenerationError(
  conversationId: string,
  turnId: string
): Promise<void> {
  try {
    await getDb()
      .update(conversations)
      .set({
        generationStatus: "error",
        activeTurnId: null,
        activeStreamId: null,
        generationStartedAt: null,
        notifyToken: null,
        updatedAt: new Date(),
      })
      .where(ownedActiveTurn(conversationId, turnId));
  } catch (markError) {
    console.error("Failed to persist chat generation error state", errorSummary(markError));
  }
}

/**
 * The `complete` updates for the turn, to run in a batch (one transaction) with its message
 * write. The first returns the token of the device to notify, if any; the second clears it.
 */
export function completeGenerationUpdates(conversationId: string, turnId: string) {
  const db = getDb();
  return [
    db
      .update(conversations)
      .set({
        generationStatus: "complete",
        activeTurnId: null,
        activeStreamId: null,
        generationStartedAt: null,
        updatedAt: new Date(),
      })
      .where(ownedActiveTurn(conversationId, turnId))
      .returning({ notifyToken: conversations.notifyToken }),
    db
      .update(conversations)
      .set({ notifyToken: null })
      .where(
        and(
          eq(conversations.id, conversationId),
          // Not another turn's token, when this one had lost the claim.
          eq(conversations.generationStatus, "complete"),
          isNotNull(conversations.notifyToken)
        )
      ),
  ] as const;
}

/**
 * Leaves a device token for the running answer (null takes it away) and returns the
 * generation status, or undefined when the conversation isn't this user's. One statement, so
 * it is entirely before or after the turn's completion: before (`streaming`), the turn
 * finds the token and sends; after (`complete`), nothing is stored and the caller sends.
 */
export async function setNotifyToken(
  conversationId: string,
  userId: string,
  token: string | null
): Promise<ChatGenerationStatus | undefined> {
  const [row] = await getDb()
    .update(conversations)
    .set({
      notifyToken: sql`case when ${conversations.generationStatus} = 'streaming' then ${token}::text end`,
      // Not activity: the conversation keeps its place in the list.
      updatedAt: sql`${conversations.updatedAt}`,
    })
    .where(ownedConversation(conversationId, userId))
    .returning({ status: conversations.generationStatus });
  return row?.status;
}

/** A conversation row as the API may return it. */
export function withoutNotifyToken({ notifyToken: _, ...conversation }: Conversation) {
  return conversation;
}
