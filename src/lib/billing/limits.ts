/**
 * The limits counted per person, and how an admin reads them. The routes that enforce a limit
 * take its limiter from here, so both look at the same counter.
 */
import { APIError } from "better-auth/api";
import { desc, eq, gt, max } from "drizzle-orm";
import { z } from "zod";
import { authUsers } from "@/lib/auth/schema";
import { emailLimiter } from "@/lib/auth/email";
import { getDb } from "@/lib/db";
import { conversations } from "@/lib/db/schema";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import {
  getSessionEntitlements,
  RATE_LIMIT_WINDOW,
  type BillingEntitlements,
  type SubscriptionPlan,
} from "./entitlements";
import {
  getWindowMs,
  type BillingUsageKind,
  type BillingUsageSnapshot,
  type BillingUsageSummary,
} from "./usage";

/** The plan's limiter for chat or search (voice search counts as search). Null without Redis. */
export function planLimiter(kind: BillingUsageKind, { plan, limits }: BillingEntitlements) {
  return monthlyLimiter(kind, plan, kind === "chat" ? limits.chatRequests : limits.searchRequests);
}
// "monthly": counters of their own, apart from those of the shorter window before 0.12.189.
const monthlyLimiter = (kind: BillingUsageKind, plan: SubscriptionPlan, limit: number) =>
  getSlidingWindowRateLimit(`${kind}:monthly:${plan}`, limit, RATE_LIMIT_WINDOW);
export const planKey = (kind: BillingUsageKind, { plan }: Pick<BillingEntitlements, "plan">, userId: string) =>
  `${kind}:${plan}:${userId}`;

/**
 * The reset time sent to clients, null when more than a day away: the apps show only its clock
 * time, and without one say "try again later". Retry-After and the headers always carry it.
 */
export const clientReset = (reset: number) => (reset - Date.now() <= 86_400_000 ? reset : null);

/** One counter as the billing page and the apps show it, read from the limiter that enforces it. */
async function usageSnapshot(
  kind: BillingUsageKind,
  userId: string,
  entitlements: BillingEntitlements
): Promise<BillingUsageSnapshot> {
  const { window } = entitlements.limits;
  const limit = entitlements.limits[kind === "chat" ? "chatRequests" : "searchRequests"];
  const base = { kind, limit, window };
  try {
    const now = await planLimiter(kind, entitlements)?.getRemaining(planKey(kind, entitlements, userId));
    if (now) {
      const used = limit - now.remaining;
      const percentUsed = Math.round((used / limit) * 100);
      return { ...base, used, remaining: now.remaining, percentUsed, resetAt: clientReset(now.reset), available: true };
    }
  } catch (error) {
    console.error("Failed to load billing usage", error);
  }
  return { ...base, used: 0, remaining: limit, percentUsed: 0, resetAt: null, available: false };
}

export async function getBillingUsageSummary(
  userId: string,
  entitlements: BillingEntitlements
): Promise<BillingUsageSummary> {
  const [chat, search] = await Promise.all([
    usageSnapshot("chat", userId, entitlements),
    usageSnapshot("search", userId, entitlements),
  ]);
  return { chat, search };
}

const PLAY_VERIFY = { limit: 120, window: "1 h" };
export const playVerifyLimiter = () =>
  getSlidingWindowRateLimit("play-verify", PLAY_VERIFY.limit, PLAY_VERIFY.window);

type Limiter = ReturnType<typeof getSlidingWindowRateLimit>;

/** Reads a counter without counting. `used` is null without Redis. */
async function read(limiter: Limiter, key: string, limit: number, window: string) {
  const now = await limiter?.getRemaining(key);
  const used = now ? limit - now.remaining : null;
  return {
    limit,
    used,
    percentUsed: used === null ? null : Math.round((used / limit) * 100),
    window,
    windowMs: getWindowMs(window),
    // As the app tells the user. The window slides, so a part comes back before and the rest after.
    resetAt: now?.reset ?? null,
  };
}

/** Plan and current limits of one person, as chat and search apply them. Writes nothing. */
export async function userLimits(
  user: { id: string; email: string },
  entitlements: Promise<BillingEntitlements> = getSessionEntitlements(user.id)
) {
  const plan = await entitlements;
  const { limits } = plan;
  const email = emailLimiter(user.email);
  const [chat, search, signInEmails, playVerify] = await Promise.all([
    read(planLimiter("chat", plan), planKey("chat", plan, user.id), limits.chatRequests, limits.window),
    read(planLimiter("search", plan), planKey("search", plan, user.id), limits.searchRequests, limits.window),
    read(email.limiter, email.key, email.limit, email.window),
    read(playVerifyLimiter(), user.id, PLAY_VERIFY.limit, PLAY_VERIFY.window),
  ]);
  return {
    userId: user.id,
    plan: plan.plan,
    source: plan.source,
    limits: { chat, search, signInEmails, playVerify },
    perRequest: { maxTopK: limits.maxTopK, maxResponseSources: limits.maxSources },
  };
}

export const resetUsageInput = z.object({ userId: z.string(), kind: z.enum(["chat", "search", "both"]) });

// Above any limit: a counter is read against one, which would hide what was used beyond it.
const NO_LIMIT = 1_000_000;

/**
 * Gives one signed-in user their chat messages, searches or both back, and says how many were used.
 * Both the Free and the Pro counter: after a change of plan the other one still counts.
 */
export async function resetUsage({ userId, kind }: z.infer<typeof resetUsageInput>) {
  const cleared: Partial<Record<BillingUsageKind, number>> = {};
  for (const one of kind === "both" ? (["chat", "search"] as const) : [kind]) {
    const used = await Promise.all(
      (["free", "pro"] as const).map(async (plan) => {
        const limiter = monthlyLimiter(one, plan, NO_LIMIT);
        if (!limiter) throw new APIError("SERVICE_UNAVAILABLE", { code: "REDIS_NOT_CONFIGURED", message: "No counters on this deployment" });
        const key = planKey(one, { plan }, userId);
        const { remaining } = await limiter.getRemaining(key);
        await limiter.resetUsedTokens(key);
        return NO_LIMIT - remaining;
      })
    );
    cleared[one] = used[0] + used[1];
  }
  return { userId, cleared };
}

/**
 * People at `percent` or more of their chat or search limit, the closest first.
 * ponytail: looks only at the 100 who chatted last within two windows, as Redis can't be asked
 * who is near a limit; someone who only searches is missed. Keep a sorted set if that matters.
 */
export async function usersNearLimit(percent: number, db = getDb()) {
  const since = new Date(Date.now() - 2 * getWindowMs(RATE_LIMIT_WINDOW));
  const active = await db
    .select({ id: authUsers.id, email: authUsers.email })
    .from(conversations)
    .innerJoin(authUsers, eq(authUsers.id, conversations.clerkUserId))
    .where(gt(conversations.updatedAt, since))
    .groupBy(authUsers.id)
    .orderBy(desc(max(conversations.updatedAt)))
    .limit(100);
  const closest = ({ limits }: Awaited<ReturnType<typeof userLimits>>) =>
    Math.max(limits.chat.percentUsed ?? 0, limits.search.percentUsed ?? 0);
  return (await Promise.all(active.map((user) => userLimits(user))))
    .filter((user) => closest(user) >= percent)
    .sort((a, b) => closest(b) - closest(a));
}
