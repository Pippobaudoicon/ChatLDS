import { createHash } from "node:crypto";

/**
 * Have I Been Pwned answered here (the haveIBeenPwned plugin asks it about every new password),
 * so the tests run offline: only `breached` are in a breach. Other requests go on to `fetch`.
 */
export function fakePwned(breached: string[] = []) {
  const next = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const prefix = String(url).match(/^https:\/\/api\.pwnedpasswords\.com\/range\/(\w{5})$/)?.[1];
    if (!prefix) return next(url, init);
    const lines = breached
      .map((password) => createHash("sha1").update(password).digest("hex").toUpperCase())
      .filter((hash) => hash.startsWith(prefix))
      .map((hash) => `${hash.slice(5)}:42`);
    return new Response(lines.join("\r\n"));
  };
}
