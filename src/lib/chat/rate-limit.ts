import { CLIENT_IP_HEADER, network } from "@/lib/auth/client-ip";
import { isGuestId } from "@/lib/auth/guest";
import type { Ratelimit } from "@upstash/ratelimit";
import type { BillingEntitlements } from "@/lib/billing/entitlements";
import { limiterName, planKey, planLimiter } from "@/lib/billing/limits";
import { getWindowMs } from "@/lib/billing/usage";
import { getSlidingWindowRateLimit, giveBackRateLimit } from "@/lib/rag/cache";
import { errorSummary } from "@/lib/safe-error";

// Plan-aware chat rate limit for POST /api/chat, and hourly caps for the other write routes.

const GUEST_IP_LIMIT_MULTIPLIER = 4;

export type ChatRateLimitResult = Awaited<ReturnType<Ratelimit["limit"]>>;

/**
 * The plan's chat limiter, or null when Redis is not configured. `giveBack` returns what this
 * request was counted, once, for when no answer comes of it.
 */
export function getChatRateLimiter(entitlements: BillingEntitlements) {
  const rateLimit = planLimiter("chat", entitlements);
  if (!rateLimit) return null;

  return async (
    req: Request,
    userId: string
  ): Promise<ChatRateLimitResult & { giveBack: () => Promise<void> }> => {
    const windowMs = getWindowMs(entitlements.limits.window);
    const taken: { name: string; key: string; reset: number }[] = [];
    const giveBack = async () => {
      // splice empties the list, so a second call gives nothing back.
      for (const { name, key, reset } of taken.splice(0)) {
        await giveBackRateLimit(name, key, reset, windowMs).catch((error) =>
          console.error("Failed to give back a chat request", errorSummary(error))
        );
      }
    };

    const key = planKey("chat", entitlements, userId);
    const result = await rateLimit.limit(key);
    if (result.success) taken.push({ name: limiterName("chat", entitlements.plan), key, reset: result.reset });
    // Clearing the guest cookie mints a fresh quota, so guests are also
    // capped per IP (loose, to tolerate shared/NAT networks).
    const ip = req.headers.get(CLIENT_IP_HEADER)?.split(",")[0]?.trim();
    if (!result.success || entitlements.plan !== "guest" || !ip) return { ...result, giveBack };

    const ipName = limiterName("chat", "guest-ip");
    const ipResult = await getSlidingWindowRateLimit(
      ipName,
      entitlements.limits.chatRequests * GUEST_IP_LIMIT_MULTIPLIER,
      entitlements.limits.window
    )!
      .limit(network(ip))
      .catch(async (error) => {
        await giveBack();
        throw error;
      });
    if (!ipResult.success) {
      await giveBack();
      return { ...ipResult, giveBack };
    }
    taken.push({ name: ipName, key: network(ip), reset: ipResult.reset });
    return { ...result, giveBack };
  };
}

/**
 * Hourly cap on a route that the chat quota does not count: the 429 to return, or null to go on.
 * Guests are capped per IP too, as in chat. Like chat: no cap without Redis, errors are thrown.
 */
export async function limitRoute(
  req: Request,
  userId: string,
  name: string,
  perHour: { user: number; guest?: number }
): Promise<Response | null> {
  const guest = isGuestId(userId);
  const limit = (guest && perHour.guest) || perHour.user;
  const own = getSlidingWindowRateLimit(`api:${name}`, limit, "1 h");
  if (!own) return null;

  let result = await own.limit(userId);
  const ip = req.headers.get(CLIENT_IP_HEADER)?.split(",")[0]?.trim();
  if (result.success && guest && ip) {
    result = await getSlidingWindowRateLimit(
      `api:${name}:guest-ip`,
      limit * GUEST_IP_LIMIT_MULTIPLIER,
      "1 h"
    )!.limit(network(ip));
  }
  if (result.success) return null;
  return Response.json(
    { error: "Rate limit exceeded", reset: result.reset },
    {
      status: 429,
      headers: { "Retry-After": String(Math.max(1, Math.ceil((result.reset - Date.now()) / 1000))) },
    }
  );
}

export function rateLimitedResponse(
  result: ChatRateLimitResult,
  entitlements: BillingEntitlements
): Response {
  return Response.json(
    {
      error: "Rate limit exceeded",
      plan: entitlements.plan,
      // The reset time is in the headers: the apps show only a clock time, wrong for days.
      reset: null,
      upgradeUrl:
        entitlements.plan === "guest" ? "/sign-up" : entitlements.isPro ? null : "/billing",
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(Math.max(1, Math.ceil((result.reset - Date.now()) / 1000))),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": String(result.remaining),
        "X-RateLimit-Reset": String(result.reset),
        "X-Subscription-Plan": entitlements.plan,
      },
    }
  );
}
