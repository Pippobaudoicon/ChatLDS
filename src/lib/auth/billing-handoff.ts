import { randomBytes } from "node:crypto";
import { getAuth } from "./server";

// The app opens the website's billing page in the system browser, signed in through a
// single-use link that lasts 60 seconds (GET /api/auth/handoff).
const identifier = (token: string) => `billing-handoff:${token}`;

export async function billingHandoffUrl(userId: string, requestUrl: string, auth = getAuth()) {
  const token = randomBytes(32).toString("base64url");
  const { internalAdapter } = await auth.$context;
  await internalAdapter.createVerificationValue({
    identifier: identifier(token),
    value: userId,
    expiresAt: new Date(Date.now() + 60_000),
  });
  const url = new URL("/api/auth/handoff", requestUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

/** The link's user, once. Null when it is unknown, used or expired. */
export async function redeemHandoff(token: string, auth = getAuth()): Promise<string | null> {
  const { internalAdapter } = await auth.$context;
  return (await internalAdapter.consumeVerificationValue(identifier(token)))?.value ?? null;
}
