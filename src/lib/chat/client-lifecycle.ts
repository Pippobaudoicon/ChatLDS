import type { UIMessage } from "ai";

import type { AssistantVersion } from "@/lib/types";

export const CHAT_GENERATION_CLAIM_TIMEOUT_MS = 30_000;
export const CHAT_GENERATION_TRANSPORT_ERROR_GRACE_MS = 5_000;

export function isGenerationClaimTimedOut(
  startedAt: number | null,
  now = Date.now()
): boolean {
  return startedAt !== null && now - startedAt >= CHAT_GENERATION_CLAIM_TIMEOUT_MS;
}

export function shouldFailGenerationClaim(
  startedAt: number | null,
  transportError: boolean,
  now = Date.now()
): boolean {
  if (isGenerationClaimTimedOut(startedAt, now)) return true;
  return (
    transportError &&
    startedAt !== null &&
    now - startedAt >= CHAT_GENERATION_TRANSPORT_ERROR_GRACE_MS
  );
}

/**
 * Whether a polled "complete" or "error" ends the turn on screen. Not if it was
 * asked for before the server owned the turn (it is the previous turn's status),
 * nor while this tab still reads the answer, unless the stream stays silent for
 * one more poll.
 */
export function polledStatusEndsTurn(poll: {
  askedBeforeClaim: boolean;
  readingStream: boolean;
  endSeenBefore: boolean;
}): boolean {
  return !poll.askedBeforeClaim && (!poll.readingStream || poll.endSeenBefore);
}

/** An assistant message with no visible text yet. */
export function isBlankAnswer(message: Pick<UIMessage, "role" | "parts">): boolean {
  return (
    message.role === "assistant" &&
    !message.parts.some((part) => part.type === "text" && part.text.trim() !== "")
  );
}

/**
 * The status row (three dots): from the send until the answer has visible text.
 * It must not depend on the SDK status, which stays "submitted" after the empty
 * assistant message is already in the list.
 */
export function shouldShowPendingAssistant(
  messages: readonly Pick<UIMessage, "role" | "parts">[],
  isStreaming: boolean
): boolean {
  const lastMessage = messages.at(-1);
  return isStreaming && (lastMessage?.role !== "assistant" || isBlankAnswer(lastMessage));
}

export function shouldAutoFocusNewChatComposer(
  conversationId: string | undefined,
  initialMessageCount: number,
  onboardingPending: boolean
): boolean {
  return (
    conversationId === undefined &&
    initialMessageCount === 0 &&
    !onboardingPending
  );
}

export function mergeRefreshedConversationFirstPage<T extends { id: string }>(
  existing: readonly T[],
  refreshedFirstPage: readonly T[],
  pageSize: number
): T[] {
  if (existing.length <= pageSize) return [...refreshedFirstPage];

  const refreshedIds = new Set(refreshedFirstPage.map((conversation) => conversation.id));
  return [
    ...refreshedFirstPage,
    ...existing.filter((conversation) => !refreshedIds.has(conversation.id)),
  ];
}

export type ChatErrorKind = "quota" | "busy" | "changed" | "network" | "generic";

/**
 * What a failed turn's error card says. HTTP errors carry the response body as
 * the message (e.g. the 429 JSON); stream errors arrive already masked, so they
 * fall through to "generic".
 */
export function chatErrorKind(error: Error | undefined, online: boolean): ChatErrorKind {
  const errorText = error?.message ?? "";
  if (/rate limit/i.test(errorText)) return "quota";
  if (/answer_changed/.test(errorText)) return "changed";
  if (/already being generated/i.test(errorText)) return "busy";
  if (error && (!online || /failed to fetch|network/i.test(errorText))) return "network";
  return "generic";
}

/**
 * The answer a regeneration produced: the last message, under a new id. After a
 * refused one the tail is the question, and the answers before it are not its own.
 */
export function regeneratedAnswer<TMessage extends Pick<UIMessage, "role" | "parts">>(
  messages: readonly TMessage[]
): TMessage | undefined {
  const last = messages.at(-1);
  return last?.role === "assistant" && !isBlankAnswer(last) ? last : undefined;
}

/**
 * Versions after a regeneration: the new answer is appended to the known
 * versions, or follows the answer it replaced when none were known.
 */
export function withRegeneratedVersion(
  existing: AssistantVersion[] | undefined,
  previousVersion: AssistantVersion,
  newVersion: AssistantVersion
): AssistantVersion[] {
  return existing && existing.length > 0
    ? [...existing, newVersion]
    : [previousVersion, newVersion];
}
