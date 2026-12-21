import { isGuestId } from "@/lib/auth/guest";
import {
  isEntitled,
  isPlayConfigured,
  logPlayError,
  playStore,
  refreshedPlayRows,
} from "@/lib/billing/play";
import { isStripeConfigured, isStripeEntitled, stripeRows } from "@/lib/billing/stripe";
import type { PlaySubscription, StripeSubscription } from "@/lib/db/schema";

export type SubscriptionPlan = "guest" | "free" | "pro";

export type BillingEntitlements = {
  plan: SubscriptionPlan;
  isPro: boolean;
  /** Pro can be bought, on the website or in Google Play (the app's upgrade button). */
  billingConfigured: boolean;
  /** The website checkout. "unavailable": the subscription lookup failed. */
  billingStatus: "enabled" | "disabled" | "unavailable";
  subscription: {
    id: string | null;
    status: string | null;
    activePlanId: string | null;
    activePlanSlug: string | null;
    currentPeriodEnd: number | null;
    /** Renews at currentPeriodEnd; false when cancelled or without a subscription. */
    autoRenewing: boolean;
  };
  limits: {
    chatRequests: number;
    searchRequests: number;
    window: string;
    maxTopK: number;
  };
  /** Where Pro comes from: Stripe (web), Google Play, both, or null when not Pro. */
  source: "web" | "play" | "both" | null;
  /** The user's current Google Play subscription, entitled or not. */
  play: {
    productId: string;
    basePlanId: string | null;
    state: string;
    expiresAt: number | null;
    autoRenewing: boolean;
  } | null;
  /** A lookup failed, so "not Pro" doesn't mean "no subscription". Not in the API body. */
  lookupFailed?: boolean;
};

type PlayStore = ReturnType<typeof playStore>;

/** What the API calls the one paid plan. */
export const PRO_PLAN = "pro_user";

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
const DEFAULT_MAX_RESPONSE_SOURCES = 50;
const DEFAULT_FREE_MAX_RESPONSE_SOURCES = 10;

function getPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** The window of the chat and search limits (guests have their own). */
export const rateLimitWindow = () =>
  process.env.SUBSCRIPTION_RATE_LIMIT_WINDOW ??
  process.env.CHAT_RATE_LIMIT_WINDOW ??
  DEFAULT_RATE_LIMIT_WINDOW;

/** Sources one answer may show in total, across every retrieval in the turn. */
export function maxResponseSources(isPro: boolean): number {
  const most = getPositiveInt(process.env.CHAT_MAX_RESPONSE_SOURCES, DEFAULT_MAX_RESPONSE_SOURCES);
  if (isPro) return most;
  return Math.min(
    most,
    getPositiveInt(
      process.env.SUBSCRIPTION_FREE_MAX_RESPONSE_SOURCES,
      DEFAULT_FREE_MAX_RESPONSE_SOURCES
    )
  );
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
    window: rateLimitWindow(),
    maxTopK: getPositiveInt(
      isPro ? process.env.SUBSCRIPTION_PRO_MAX_TOP_K : process.env.SUBSCRIPTION_FREE_MAX_TOP_K,
      isPro ? DEFAULT_PRO_MAX_TOP_K : DEFAULT_FREE_MAX_TOP_K
    ),
  };
}

function freeEntitlements(): BillingEntitlements {
  return {
    plan: "free",
    isPro: false,
    billingConfigured: isStripeConfigured() || isPlayConfigured(),
    billingStatus: isStripeConfigured() ? "enabled" : "disabled",
    subscription: {
      id: null,
      status: null,
      activePlanId: null,
      activePlanSlug: null,
      currentPeriodEnd: null,
      autoRenewing: false,
    },
    limits: getLimits("free"),
    source: null,
    play: null,
  };
}

/** A database error reads as "not Pro", so it can't take chat down for every free user. */
const findWebRow = (rows: Promise<StripeSubscription[]>) =>
  rows
    .then((found) => found.find((row) => isStripeEntitled(row)) ?? null)
    .catch((error) => {
      console.error("[stripe] entitlement failed", error);
      return undefined;
    });

/**
 * Plan and limits for the per-request hot paths (chat, search): one query on each
 * subscription table, no call to Stripe or Google. Pages that display subscription
 * details use getBillingEntitlements.
 *
 * ponytail: `store` and `webRows` are parameters only so the tests can pass fakes.
 */
export async function getSessionEntitlements(
  userId: string,
  store?: PlayStore,
  webRows = stripeRows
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
  const [web, play] = await Promise.all([
    findWebRow(webRows(userId)),
    Promise.resolve()
      .then(() => (store ?? playStore()).findByUser(userId))
      .catch((error) => {
        logPlayError("entitlement", error);
        return [];
      }),
  ]);
  return combine(free, web, play);
}

/** The same with subscription details, after refetching a lapsed Play subscription. */
export async function getBillingEntitlements(
  userId: string,
  store?: PlayStore,
  webRows = stripeRows
): Promise<BillingEntitlements> {
  // Guests have no subscription to look up.
  if (isGuestId(userId)) return getSessionEntitlements(userId);

  const [web, rows] = await Promise.all([
    findWebRow(webRows(userId)),
    Promise.resolve()
      .then(() => refreshedPlayRows(userId, store ?? playStore()))
      .catch((error) => {
        logPlayError("entitlement", error);
        return null;
      }),
  ]);
  const entitlements = combine(freeEntitlements(), web, rows ?? []);
  return web === undefined || !rows ? { ...entitlements, lookupFailed: true } : entitlements;
}

function combine(
  free: BillingEntitlements,
  web: StripeSubscription | null | undefined,
  rows: PlaySubscription[]
): BillingEntitlements {
  const entitled = rows.filter((row) => isEntitled(row));
  // The one that grants access, else the latest still worth showing (on hold,
  // paused, pending).
  const current = (
    entitled.length > 0
      ? entitled
      : rows.filter((row) => !row.replacedBy && !/_(EXPIRED|CANCELED)$/.test(row.state))
  ).sort((a, b) => (b.expiresAt?.getTime() ?? 0) - (a.expiresAt?.getTime() ?? 0))[0];
  const plan = web || entitled.length > 0 ? "pro" : "free";

  return {
    ...free,
    plan,
    isPro: plan === "pro",
    billingStatus: web === undefined ? "unavailable" : free.billingStatus,
    subscription: web
      ? {
          id: web.subscriptionId,
          status: web.status,
          activePlanId: PRO_PLAN,
          activePlanSlug: PRO_PLAN,
          currentPeriodEnd: web.currentPeriodEnd.getTime(),
          autoRenewing: !web.cancelAtPeriodEnd,
        }
      : free.subscription,
    limits: getLimits(plan),
    source: web ? (entitled.length > 0 ? "both" : "web") : entitled.length > 0 ? "play" : null,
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
