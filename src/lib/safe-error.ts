// Errors raised next to conversation text can hold it (drizzle puts the query parameters in the
// message, the AI SDK the model's answer), so only their name, code, HTTP status, finish reason
// and stack frames may reach the logs.

export function errorSummary(error: unknown) {
  const { name, code, cause, statusCode, finishReason } = (error ?? {}) as {
    name?: string;
    code?: string;
    cause?: { code?: string };
    statusCode?: number;
    finishReason?: string;
  };
  return { name, code: code ?? cause?.code, status: statusCode, finishReason };
}

/** An error to rethrow in place of one that may hold conversation text. */
export function safeError(where: string, error: unknown): Error {
  const { name, code } = errorSummary(error);
  const safe = new Error(`${where} failed (${[name, code].filter(Boolean).join(" ")})`);
  // The original's `at file:line:col` lines, after its message is taken out of the stack.
  const { message = "", stack = "" } = (error ?? {}) as { message?: string; stack?: string };
  const frames = stack.replace(message, "").split("\n").filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line));
  if (frames.length) safe.stack = [`Error: ${safe.message}`, ...frames].join("\n");
  return safe;
}
