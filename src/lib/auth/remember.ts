import { getRedis } from "@/lib/rag/cache";

// "Stay signed in" cookies issued before the move to Better Auth: `<userId>:<secret>`,
// with sha256(secret) -> userId in Redis. No new ones are made; clerk-bridge.ts trades
// the old ones for a session.
export const REMEMBER_COOKIE = "chatlds_remember";

function parse(value: string) {
  const i = value.lastIndexOf(":");
  return i > 0 ? { userId: value.slice(0, i), secret: value.slice(i + 1) } : null;
}

async function redisKey(secret: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return `remember:${Buffer.from(digest).toString("hex")}`;
}

const endedKey = (userId: string) => `remember-ended:${userId}`;

/** The cookie's user, or null when the secret is unknown, expired or forged. */
export async function rememberedUserId(value: string): Promise<string | null> {
  const parsed = parse(value);
  if (!parsed) return null;
  const [owner, ended] = await getRedis().mget<(string | null)[]>(
    await redisKey(parsed.secret),
    endedKey(parsed.userId)
  );
  return owner === parsed.userId && !ended ? owner : null;
}

/** Refuses every cookie of this user: their secrets can't be listed. */
export async function forgetAllRemembered(userId: string) {
  // A year, like the cookies themselves.
  await getRedis().set(endedKey(userId), 1, { ex: 365 * 24 * 60 * 60 });
}

export async function forgetRemembered(value: string) {
  const parsed = parse(value);
  if (parsed) await getRedis().del(await redisKey(parsed.secret));
}
