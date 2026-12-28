"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UIMessage } from "ai";

import {
  assistantVersionsByPosition,
  regeneratedAnswer,
  withRegeneratedVersion,
} from "@/lib/chat/client-lifecycle";
import type { AssistantVersion, MessageMetadata, SourceChunk } from "@/lib/types";

import { getPlainText } from "../chat-utils";

const NO_VERSIONS: Record<string, AssistantVersion[]> = {};

/**
 * Answer versions (one per regeneration) and which one each message shows.
 * Stored versions come by message id, falling back to position for messages
 * whose id changed on the client. A regeneration started with
 * `beginRegeneration` is recorded as a new version once streaming ends, or the
 * messages from before it come back if it gave no answer.
 */
export function useMessageVersions({
  messages,
  setMessages,
  isStreaming,
  initialMessageVersions,
  initialAssistantVersions,
}: {
  messages: UIMessage[];
  setMessages: (messages: UIMessage[]) => void;
  isStreaming: boolean;
  initialMessageVersions: Record<string, AssistantVersion[]>;
  initialAssistantVersions: AssistantVersion[][];
}) {
  const [messageVersions, setMessageVersions] =
    useState<Record<string, AssistantVersion[]>>(initialMessageVersions);
  const [selectedVersionIndex, setSelectedVersionIndex] = useState<Record<string, number>>({});
  const storedVersionsByPosition = useMemo(
    () =>
      initialAssistantVersions.length === 0
        ? NO_VERSIONS
        : assistantVersionsByPosition(messages, initialAssistantVersions),
    [initialAssistantVersions, messages]
  );
  const pendingRegenerationRef = useRef<
    | {
        previousVersion: AssistantVersion;
        previousMessages: UIMessage[];
        previousVersions: AssistantVersion[] | undefined;
      }
    | null
  >(null);

  const versionsFor = (messageId: string): AssistantVersion[] | undefined =>
    messageVersions[messageId] ?? storedVersionsByPosition[messageId];

  /** The version a message shows: the one picked, else the latest. */
  const activeVersionIndexFor = (messageId: string): number | undefined => {
    const selected = selectedVersionIndex[messageId];
    if (selected !== undefined) return selected;
    const versions = versionsFor(messageId);
    return versions ? Math.max(versions.length - 1, 0) : undefined;
  };

  const selectVersion = useCallback((messageId: string, index: number) => {
    setSelectedVersionIndex((prev) => ({ ...prev, [messageId]: index }));
  }, []);

  // The new answer has another id: its versions come from the one it replaces.
  const beginRegeneration = useCallback(
    (messageId: string, previousVersion: AssistantVersion, previousMessages: UIMessage[]) => {
      pendingRegenerationRef.current = {
        previousVersion,
        previousMessages,
        previousVersions: messageVersions[messageId] ?? storedVersionsByPosition[messageId],
      };
    },
    [messageVersions, storedVersionsByPosition]
  );

  /** Every message on screen was replaced: take the versions stored with the new ones. */
  const replaceVersions = useCallback((storedMessages: UIMessage[]) => {
    pendingRegenerationRef.current = null;
    setMessageVersions(
      Object.fromEntries(
        storedMessages.map((message) => [
          message.id,
          (message.metadata as MessageMetadata | undefined)?.versions ?? [],
        ])
      )
    );
    setSelectedVersionIndex({});
  }, []);

  const resetVersions = useCallback(() => {
    pendingRegenerationRef.current = null;
    setMessageVersions({});
    setSelectedVersionIndex({});
  }, []);

  useEffect(() => {
    const pending = pendingRegenerationRef.current;
    if (!pending || isStreaming) return;

    pendingRegenerationRef.current = null;
    const answer = regeneratedAnswer(messages);
    if (!answer) {
      // Refused before it started (limit, busy, offline): put the old answer back.
      setMessages(pending.previousMessages);
      return;
    }

    const newText = getPlainText(answer);
    const newSources = ((answer.metadata as MessageMetadata | undefined)?.sources ?? []) as SourceChunk[];
    const messageId = answer.id;
    let nextLength = 0;
    setMessageVersions((prev) => {
      const versions = withRegeneratedVersion(
        pending.previousVersions,
        pending.previousVersion,
        { text: newText, sources: newSources }
      );
      nextLength = versions.length;
      return { ...prev, [messageId]: versions };
    });
    setSelectedVersionIndex((prev) => {
      return { ...prev, [messageId]: Math.max(nextLength - 1, 0) };
    });
  }, [isStreaming, messages, setMessages]);

  return {
    versionsFor,
    activeVersionIndexFor,
    selectVersion,
    beginRegeneration,
    replaceVersions,
    resetVersions,
  };
}
