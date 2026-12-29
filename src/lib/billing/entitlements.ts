import { isGuestId } from "@/lib/auth/guest";
import { CAPABILITIES, type Capabilities } from "@/lib/billing/capabilities";
import {
  isEntitled,
  isPlayConfigured,
  logPlayError,
  playStore,
  refreshedPlayRows,
} from "@/lib/billing/play";
import { planLimits } from "@/lib/billing/plan-limits";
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
    /** Sources one answer may use at most, across every retrieval in the turn. */
    maxSources: number;
    /** Results of one search on the search page. */
    maxTopK: number;
  };
  /** What the plan can do. Check these, not `plan`. */
  capabilities: Capabilities;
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

/** Sliding, for every plan: used requests come back gradually, not all on one date. */
export const RATE_LIMIT_WINDOW = "30d";
const DEFAULT_FREE_MAX_TOP_K = 10;
const DEFAULT_PRO_MAX_TOP_K = 20;

function getPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

type Plans = Awaited<ReturnType<typeof planLimits>>;

function getLimits(plan: SubscriptionPlan, plans: Plans): BillingEntitlements["limits"] {
  const isPro = plan === "pro";
  return {
    ...plans[plan],
    window: RATE_LIMIT_WINDOW,
    maxTopK: getPositiveInt(
      isPro ? process.env.SUBSCRIPTION_PRO_MAX_TOP_K : process.env.SUBSCRIPTION_FREE_MAX_TOP_K,
      isPro ? DEFAULT_PRO_MAX_TOP_K : DEFAULT_FREE_MAX_TOP_K
    ),
  };
}

function freeEntitlements(plans: Plans): BillingEntitlements {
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
    limits: getLimits("free", plans),
    capabilities: CAPABILITIES.free,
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
 * subscription table (the plans' numbers are kept a minute), no call to Stripe or Google. Pages that display subscription
 * details use getBillingEntitlements.
 *
 * ponytail: `store` and `webRows` are parameters only so the tests can pass fakes.
 */
export async function getSessionEntitlements(
  userId: string,
  store?: PlayStore,
  webRows = stripeRows
): Promise<BillingEntitlements> {
  if (isGuestId(userId)) {
    const plans = await planLimits();
    return {
      ...freeEntitlements(plans),
      plan: "guest",
      limits: getLimits("guest", plans),
      capabilities: CAPABILITIES.guest,
    };
  }
  const [plans, web, play] = await Promise.all([
    planLimits(),
    findWebRow(webRows(userId)),
    Promise.resolve()
      .then(() => (store ?? playStore()).findByUser(userId))
      .catch((error) => {
        logPlayError("entitlement", error);
        return [];
      }),
  ]);
  return combine(plans, web, play);
}

/** The same with subscription details, after refetching a lapsed Play subscription. */
export async function getBillingEntitlements(
  userId: string,
  store?: PlayStore,
  webRows = stripeRows
): Promise<BillingEntitlements> {
  // Guests have no subscription to look up.
  if (isGuestId(userId)) return getSessionEntitlements(userId);

  const [plans, web, rows] = await Promise.all([
    planLimits(),
    findWebRow(webRows(userId)),
    Promise.resolve()
      .then(() => refreshedPlayRows(userId, store ?? playStore()))
      .catch((error) => {
        logPlayError("entitlement", error);
        return null;
      }),
  ]);
  const entitlements = combine(plans, web, rows ?? []);
  return web === undefined || !rows ? { ...entitlements, lookupFailed: true } : entitlements;
}

function combine(
  plans: Plans,
  web: StripeSubscription | null | undefined,
  rows: PlaySubscription[]
): BillingEntitlements {
  const free = freeEntitlements(plans);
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
    limits: getLimits(plan, plans),
    capabilities: CAPABILITIES[plan],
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
