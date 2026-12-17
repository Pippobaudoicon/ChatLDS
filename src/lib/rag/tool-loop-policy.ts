/** Model + tool steps per turn at most. */
export const MAX_CHAT_STEPS = 4;

/**
 * Tool use is off only when the answer must be written now: on regenerate with
 * fixed chunks, and on the last step. Otherwise every step sends the same tools,
 * tool choice and instructions: changing any of them re-bills the prompt at full
 * price instead of reading it from the prompt cache. A second retrieval round is
 * refused by the tools themselves (see `createRagTools`).
 */
export function prepareChatToolStep(
  steps: readonly unknown[],
  hasFixedChunks = false
): { toolChoice: "none" } | undefined {
  return hasFixedChunks || steps.length >= MAX_CHAT_STEPS - 1 ? { toolChoice: "none" } : undefined;
}
