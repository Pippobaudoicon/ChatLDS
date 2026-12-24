// Errors raised next to conversation text can hold it (drizzle puts the query parameters in the
// message, the AI SDK the model's answer), so only their name and code may reach the logs.

export function errorSummary(error: unknown) {
  const { name, code, cause } = (error ?? {}) as {
    name?: string;
    code?: string;
    cause?: { code?: string };
  };
  return { name, code: code ?? cause?.code };
}

/** An error to rethrow in place of one that may hold conversation text. */
export function safeError(where: string, error: unknown): Error {
  const { name, code } = errorSummary(error);
  return new Error(`${where} failed (${[name, code].filter(Boolean).join(" ")})`);
}
