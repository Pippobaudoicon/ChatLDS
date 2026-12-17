/** Model + tool steps per turn at most. */
export const MAX_CHAT_STEPS = 4;

/**
 * Tool use is off only when the answer must be written now: on regenerate with
 * fixed chunks, and on the last step. Otherwise every step sends the same tools,
 * tool choice and instructions: changing any of them re-bills the prompt at full
 * price instead of reading it from the prompt cache. A second retrieval round is
 * refused by the tools themselves (see `createRagTools`).
 */
export function prepareChatToolStep<M>(
  steps: readonly unknown[],
  hasFixedChunks = false,
  messages?: readonly M[]
): { toolChoice?: "none"; messages?: (M | { role: "user"; content: string })[] } | undefined {
  const step = hasFixedChunks || steps.length >= MAX_CHAT_STEPS - 1 ? { toolChoice: "none" as const } : {};
  // After tool results (mostly English) the question is far behind: say the language rule
  // again at the end. Appended only, so everything before it stays the same bytes.
  if (steps.length > 0 && messages) return { ...step, messages: [...messages, { role: "user", content: ANSWER_LANGUAGE_REMINDER }] };
  return "toolChoice" in step ? step : undefined;
}

export const ANSWER_LANGUAGE_REMINDER =
  "Answer in the language of the Question above, not in the language of the tool results (usually English).";
