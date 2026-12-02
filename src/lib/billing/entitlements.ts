import { clerkClient } from "@clerk/nextjs/server";
import { isGuestId } from "@/lib/auth/guest";
import { isEntitled, logPlayError, playStore, refreshedPlayRows } from "@/lib/billing/play";
import type { PlaySubscription } from "@/lib/db/schema";

export type SubscriptionPlan = "guest" | "free" | "pro";

export type BillingEntitlements = {
  plan: SubscriptionPlan;
  isPro: boolean;
  billingConfigured: boolean;
  billingStatus: "enabled" | "disabled" | "unavailable";
  subscription: {
    id: string | null;
    status: string | null;
    activePlanId: string | null;
    activePlanSlug: string | null;
    currentPeriodEnd: number | null;
  };
  limits: {
    chatRequests: number;
    searchRequests: number;
    window: string;
    maxTopK: number;
  };
  /** Where Pro comes from: Clerk (web), Google Play, both, or null when not Pro. */
  source: "web" | "play" | "both" | null;
  /** The user's current Google Play subscription, entitled or not. */
  play: {
    productId: string;
    basePlanId: string | null;
    state: string;
    expiresAt: number | null;
    autoRenewing: boolean;
  } | null;
  /** The Play lookup failed, so `play` null doesn't mean "no subscription". Not in the API body. */
  playUnknown?: boolean;
};

type BillingEntitlementOptions = {
  hasPlan?: (plan: string) => boolean;
};

type PlayStore = ReturnType<typeof playStore>;

type CachedEntitlements = {
  value: BillingEntitlements;
  expiresAt: number;
};

const CACHE_TTL_MS = 60 * 1000;
const entitlementCache = new Map<string, CachedEntitlements>();

const ACTIVE_ITEM_STATUSES = new Set(["active", "upcoming"]);
const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "past_due"]);

const DEFAULT_FREE_CHAT_LIMIT = 30;
const DEFAULT_PRO_CHAT_LIMIT = 300;
const DEFAULT_FREE_SEARCH_LIMIT = 60;
const DEFAULT_PRO_SEARCH_LIMIT = 600;
const DEFAULT_RATE_LIMIT_WINDOW = "1h";
const DEFAULT_FREE_MAX_TOP_K = 10;
// ponytail: rolling 30-day window ~= "lifetime" for a guest; env knobs when tuning is needed.
const GUEST_CHAT_LIMIT = 5;
const GUEST_RATE_LIMIT_WINDOW = "30d";
const DEFAULT_PRO_MAX_TOP_K = 20;

function getPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getConfiguredProPlanIds(): string[] {
  return [
    process.env.CLERK_BILLING_PRO_PLAN_ID,
    process.env.CLERK_BILLING_PRO_PLAN_KEY,
    process.env.NEXT_PUBLIC_CLERK_BILLING_PRO_PLAN_ID,
    process.env.NEXT_PUBLIC_CLERK_BILLING_PRO_PLAN_KEY,
    "pro_user",
  ]
    .flatMap((value) => value?.split(",") ?? [])
    .map((value) => value.trim())
    .filter(Boolean);
}

export function getConfiguredProPlanSlugs(): string[] {
  return [
    process.env.CLERK_BILLING_PRO_PLAN_SLUG,
    process.env.NEXT_PUBLIC_CLERK_BILLING_PRO_PLAN_SLUG,
    "pro_user",
    "pro",
  ]
    .flatMap((value) => value?.split(",") ?? [])
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

function getLimits(plan: SubscriptionPlan): BillingEntitlements["limits"] {
  const isPro = plan === "pro";
  return {
    chatRequests: getPositiveInt(
      isPro
        ? process.env.SUBSCRIPTION_PRO_CHAT_RATE_LIMIT
        : process.env.CHAT_RATE_LIMIT_MAX_REQUESTS,
      isPro ? DEFAULT_PRO_CHAT_LIMIT : DEFAULT_FREE_CHAT_LIMIT
    ),
    searchRequests: getPositiveInt(
      isPro
        ? process.env.SUBSCRIPTION_PRO_SEARCH_RATE_LIMIT
        : process.env.SUBSCRIPTION_FREE_SEARCH_RATE_LIMIT,
      isPro ? DEFAULT_PRO_SEARCH_LIMIT : DEFAULT_FREE_SEARCH_LIMIT
    ),
    window:
      process.env.SUBSCRIPTION_RATE_LIMIT_WINDOW ??
      process.env.CHAT_RATE_LIMIT_WINDOW ??
      DEFAULT_RATE_LIMIT_WINDOW,
    maxTopK: getPositiveInt(
      isPro ? process.env.SUBSCRIPTION_PRO_MAX_TOP_K : process.env.SUBSCRIPTION_FREE_MAX_TOP_K,
      isPro ? DEFAULT_PRO_MAX_TOP_K : DEFAULT_FREE_MAX_TOP_K
    ),
  };
}

function getConfiguredProPlanKeys(): string[] {
  return [...new Set([...getConfiguredProPlanIds(), ...getConfiguredProPlanSlugs()])];
}

function freeEntitlements({
  billingStatus = "enabled",
  subscription = {},
}: {
  billingStatus?: BillingEntitlements["billingStatus"];
  subscription?: Partial<BillingEntitlements["subscription"]>;
} = {}): BillingEntitlements {
  return {
    plan: "free",
    isPro: false,
    billingConfigured: getConfiguredProPlanIds().length > 0,
    billingStatus,
    subscription: {
      id: null,
      status: null,
      activePlanId: null,
      activePlanSlug: null,
      currentPeriodEnd: null,
      ...subscription,
    },
    limits: getLimits("free"),
    source: null,
    play: null,
  };
}

function isBillingNotEnabledError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { status, errors } = error as {
    status?: unknown;
    errors?: Array<{ code?: unknown }>;
  };
  return (
    status === 403 &&
    Array.isArray(errors) &&
    errors.some((entry) => entry?.code === "billing_not_enabled")
  );
}

/**
 * One query on rag_play_subscriptions. A database error reads as "not Pro", so
 * it can't take chat down for every free user.
 */
async function isPlayPro(userId: string, store?: PlayStore): Promise<boolean> {
  try {
    return (await (store ?? playStore()).findByUser(userId)).some((row) => isEntitled(row));
  } catch (error) {
    logPlayError("entitlement", error);
    return false;
  }
}

/**
 * Plan and limits for the per-request hot paths (chat, search): the session
 * claims (`has({ plan })`), then, only if they say not Pro, the Google Play
 * table. No Clerk Backend API or Google call. Pages that display subscription
 * details use getBillingEntitlements.
 */
export async function getSessionEntitlements(
  userId: string,
  hasPlan: (plan: string) => boolean,
  store?: PlayStore
): Promise<BillingEntitlements> {
  const free = freeEntitlements();
  if (isGuestId(userId)) {
    return {
      ...free,
      plan: "guest",
      limits: {
        ...free.limits,
        chatRequests: GUEST_CHAT_LIMIT,
        window: GUEST_RATE_LIMIT_WINDOW,
      },
    };
  }
  const web = getConfiguredProPlanKeys().some(hasPlan);
  const play = !web && (await isPlayPro(userId, store));
  return web || play
    ? {
        ...free,
        plan: "pro",
        isPro: true,
        limits: getLimits("pro"),
        source: web ? "web" : "play",
      }
    : free;
}

/**
 * Clerk and Google Play combined, with subscription details. Only the Clerk half
 * is cached: a Play purchase made through another instance must show at once.
 */
export async function getBillingEntitlements(
  userId: string,
  options: BillingEntitlementOptions = {},
  store?: PlayStore
): Promise<BillingEntitlements> {
  // Guests have no subscription to look up.
  if (isGuestId(userId)) return getSessionEntitlements(userId, () => false);

  const [web, rows] = await Promise.all([
    getClerkEntitlements(userId, options),
    Promise.resolve()
      .then(() => refreshedPlayRows(userId, store ?? playStore()))
      .catch((error) => {
        logPlayError("entitlement", error);
        return null;
      }),
  ]);
  return rows ? withPlay(web, rows) : { ...withPlay(web, []), playUnknown: true };
}

function withPlay(web: BillingEntitlements, rows: PlaySubscription[]): BillingEntitlements {
  const entitled = rows.filter((row) => isEntitled(row));
  // The one that grants access, else the latest still worth showing (on hold,
  // paused, pending).
  const current = (
    entitled.length > 0
      ? entitled
      : rows.filter((row) => !row.replacedBy && !/_(EXPIRED|CANCELED)$/.test(row.state))
  ).sort((a, b) => (b.expiresAt?.getTime() ?? 0) - (a.expiresAt?.getTime() ?? 0))[0];
  const isPro = web.isPro || entitled.length > 0;

  return {
    ...web,
    plan: isPro ? "pro" : web.plan,
    isPro,
    limits: isPro ? getLimits("pro") : web.limits,
    source: web.isPro ? (entitled.length > 0 ? "both" : "web") : isPro ? "play" : null,
    play: current
      ? {
          productId: current.productId,
          basePlanId: current.basePlanId,
          state: current.state,
          expiresAt: current.expiresAt?.getTime() ?? null,
          autoRenewing: current.autoRenewing,
        }
      : null,
  };
}

async function getClerkEntitlements(
  userId: string,
  options: BillingEntitlementOptions
): Promise<BillingEntitlements> {
  const cached = entitlementCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const proPlanIds = getConfiguredProPlanIds();
  const proPlanSlugs = getConfiguredProPlanSlugs();
  const hasProPlan = getConfiguredProPlanKeys().some((plan) => options.hasPlan?.(plan));

  if (proPlanIds.length === 0) {
    const value = freeEntitlements();
    entitlementCache.set(userId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  }

  try {
    const client = await clerkClient();
    const subscription = await client.billing.getUserBillingSubscription(userId);
    const activeItems = subscription.subscriptionItems.filter((item) =>
      ACTIVE_ITEM_STATUSES.has(item.status)
    );
    const proItem =
      activeItems.find((item) => item.planId && proPlanIds.includes(item.planId)) ??
      activeItems.find((item) => {
        const slug = item.plan?.slug?.toLowerCase();
        return slug ? proPlanSlugs.includes(slug) : false;
      });

    const subscriptionActive = ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status);
    const plan: SubscriptionPlan = (subscriptionActive && proItem) || hasProPlan ? "pro" : "free";
    const activeItem = proItem ?? activeItems[0] ?? null;

    const value: BillingEntitlements = {
      plan,
      isPro: plan === "pro",
      billingConfigured: true,
      billingStatus: "enabled",
      subscription: {
        id: subscription.id,
        status: subscription.status,
        activePlanId: activeItem?.planId ?? null,
        activePlanSlug: activeItem?.plan?.slug ?? null,
        currentPeriodEnd: activeItem?.periodEnd ?? null,
      },
      limits: getLimits(plan),
      source: null,
      play: null,
    };

    entitlementCache.set(userId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  } catch (error) {
    if (!isBillingNotEnabledError(error)) {
      console.error("Failed to load Clerk billing subscription", error);
    }

    const plan: SubscriptionPlan = hasProPlan ? "pro" : "free";
    const value: BillingEntitlements =
      plan === "pro"
        ? {
            plan: "pro",
            isPro: true,
            billingConfigured: true,
            billingStatus: isBillingNotEnabledError(error) ? "disabled" : "unavailable",
            subscription: {
              id: null,
              status: "active",
              activePlanId: null,
              activePlanSlug: "pro_user",
              currentPeriodEnd: null,
            },
            limits: getLimits("pro"),
            source: null,
            play: null,
          }
        : freeEntitlements({
            billingStatus: isBillingNotEnabledError(error) ? "disabled" : "unavailable",
          });
    entitlementCache.set(userId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  }
}

export function clearBillingEntitlementsCache(userId: string): void {
  entitlementCache.delete(userId);
}
