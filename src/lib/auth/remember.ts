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

/** The cookie's user, or null when the secret is unknown, expired or forged. */
export async function rememberedUserId(value: string): Promise<string | null> {
  const parsed = parse(value);
  if (!parsed) return null;
  const owner = await getRedis().get<string>(await redisKey(parsed.secret));
  return owner === parsed.userId ? owner : null;
}

export async function forgetRemembered(value: string) {
  const parsed = parse(value);
  if (parsed) await getRedis().del(await redisKey(parsed.secret));
}
