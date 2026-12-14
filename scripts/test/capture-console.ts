/**
 * Runs `fn` with console.warn/console.error captured instead of printed, for
 * tests that exercise an expected failure path (the code under test logs it,
 * with a stack, on purpose). Returns the result and one line per logged call,
 * so the test can assert the failure was logged. PASS/FAIL lines use
 * console.log and still print.
 */
export async function captureConsole<T>(
  fn: () => PromiseLike<T> | T
): Promise<{ result: T; logged: string[] }> {
  const { warn, error } = console;
  const logged: string[] = [];
  const capture = (...args: unknown[]) => {
    logged.push(
      args
        .map((arg) =>
          arg instanceof Error ? arg.message : typeof arg === "string" ? arg : JSON.stringify(arg)
        )
        .join(" ")
    );
  };
  console.warn = capture;
  console.error = capture;
  try {
    return { result: await fn(), logged };
  } finally {
    console.warn = warn;
    console.error = error;
  }
}
