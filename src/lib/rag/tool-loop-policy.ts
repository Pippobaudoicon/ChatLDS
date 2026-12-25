import { ToolChoiceViolationError, type TextStreamPart, type ToolSet } from "ai";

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
  messages?: readonly M[],
  question = ""
): { toolChoice?: "none"; messages?: (M | { role: "user"; content: string })[] } | undefined {
  const step = hasFixedChunks || steps.length >= MAX_CHAT_STEPS - 1 ? { toolChoice: "none" as const } : {};
  // After a tool step the model sometimes answers in English to a non-English question, even
  // when the passages are Italian (cause not established). Repeating the question at the end
  // reduces it. Appended only, so everything before it stays the same bytes.
  if (steps.length > 0 && messages) return { ...step, messages: [...messages, { role: "user", content: answerReminder(question) }] };
  return "toolChoice" in step ? step : undefined;
}

/** The question again, word for word: the last text the model reads is then in its language. */
export const answerReminder = (question: string) =>
  `Now answer this question, in the language it is written in: "${question}"`;

/**
 * With tool choice none the model can still return a tool call, which `ai` reports
 * as an error after the text. If text was written, the client must not see it.
 */
export function keepTextOnToolChoiceViolation<TOOLS extends ToolSet>() {
  let hasText = false;
  return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
    transform(part, controller) {
      if (part.type === "text-delta" && part.text.trim()) hasText = true;
      if (hasText && part.type === "error" && ToolChoiceViolationError.isInstance(part.error)) return;
      controller.enqueue(part);
    },
  });
}
