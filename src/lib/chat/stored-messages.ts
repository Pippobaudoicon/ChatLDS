import type { UIMessage } from "ai";

import { isChatGenerationActive } from "@/lib/chat/generation";
import type { messages } from "@/lib/db/schema";
import type { ChatGenerationStatus } from "@/lib/types";

export type StoredChatMessage = Pick<
  typeof messages.$inferSelect,
  "id" | "role" | "content" | "sourcesJson" | "versionsJson" | "detailsJson"
>;

/** A stored message as the chat shows it, with sources, versions and details. */
export function toChatMessage(msg: StoredChatMessage): UIMessage {
  return {
    id: String(msg.id),
    role: msg.role as "user" | "assistant",
    parts: [{ type: "text", text: msg.content }],
    metadata:
      msg.sourcesJson || msg.versionsJson || msg.detailsJson
        ? {
            sources: msg.sourcesJson ?? undefined,
            versions: msg.versionsJson ?? undefined,
            details: msg.detailsJson ?? undefined,
          }
        : undefined,
  };
}

/**
 * The stored messages to open a conversation with. During a turn the tail is the
 * question; an answer there is the one being regenerated, about to be replaced.
 */
export function messagesToOpen<TMessage extends { role: string }>(
  storedMessages: TMessage[],
  status: ChatGenerationStatus
): TMessage[] {
  return isChatGenerationActive(status) && storedMessages.at(-1)?.role === "assistant"
    ? storedMessages.slice(0, -1)
    : storedMessages;
}
