/**
 * ChatLDS Pro bought on the website: Stripe Checkout, the customer portal, and
 * the one function that turns a Stripe subscription into a
 * rag_stripe_subscriptions row. Stripe is the source of truth: every sync
 * refetches the subscription, so the order of webhooks doesn't matter.
 *
 * Managed Payments makes Stripe the seller ("Sold through Link"): it collects and
 * files the VAT, sends the receipts and handles refund requests.
 */
import Stripe from "stripe";
import { eq, lte } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { stripeSubscriptions, type StripeSubscription } from "@/lib/db/schema";
import { PRO_PRICE_CENTS, type BillingPeriod } from "./prices";

export const isStripeConfigured = () => !!process.env.STRIPE_SECRET_KEY;

let client: Stripe | null = null;

export function getStripe(): Stripe {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is not set");
  return (client ??= new Stripe(process.env.STRIPE_SECRET_KEY));
}

// past_due: Stripe is still retrying the card, then it cancels.
const ENTITLED_STATUSES = new Set(["active", "trialing", "past_due"]);
const ENDED_STATUSES = new Set(["canceled", "incomplete_expired"]);
// Room for a late renewal webhook. Stripe retries them for up to three days.
const RENEWAL_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

export function isStripeEntitled(row: StripeSubscription, now = Date.now()): boolean {
  const grace = row.cancelAtPeriodEnd ? 0 : RENEWAL_GRACE_MS;
  return ENTITLED_STATUSES.has(row.status) && row.currentPeriodEnd.getTime() + grace > now;
}

export async function stripeRows(userId: string, db = getDb()): Promise<StripeSubscription[]> {
  return db.select().from(stripeSubscriptions).where(eq(stripeSubscriptions.clerkUserId, userId));
}

/** Refetches a subscription and stores it. Idempotent. */
export async function syncSubscription(id: string, stripe = getStripe(), db = getDb()) {
  const updatedAt = new Date();
  const sub = await stripe.subscriptions.retrieve(id);
  const userId = sub.metadata.userId;
  const item = sub.items.data[0];
  if (!userId || !item) {
    console.warn("[stripe] subscription without a ChatLDS user", id);
    return;
  }
  const row = {
    subscriptionId: sub.id,
    clerkUserId: userId,
    customerId: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
    status: sub.status,
    currentPeriodEnd: new Date(item.current_period_end * 1000),
    // A date set in Stripe's dashboard fills only cancel_at.
    cancelAtPeriodEnd: sub.cancel_at_period_end || sub.cancel_at !== null,
    updatedAt,
  };
  // Only a live subscription may create the row: the last webhook of a deleted
  // account must not bring it back.
  if (ENDED_STATUSES.has(sub.status)) {
    await db
      .update(stripeSubscriptions)
      .set(row)
      .where(eq(stripeSubscriptions.subscriptionId, sub.id));
    return;
  }
  await db
    .insert(stripeSubscriptions)
    .values(row)
    .onConflictDoUpdate({
      target: stripeSubscriptions.subscriptionId,
      set: row,
      setWhere: lte(stripeSubscriptions.updatedAt, updatedAt),
    });
}

/**
 * The Stripe Checkout page to open, or null when this user already has a live
 * subscription: someone who paid and closed the tab before any webhook arrived must not
 * pay twice. It is stored on the way, so /billing shows it.
 *
 * ponytail: the price is inline, so there is no catalogue to keep in step with
 * the site. Move to catalogue prices if the portal must offer month/year switching.
 */
export async function checkoutUrl(userId: string, period: BillingPeriod, origin: string) {
  const stripe = getStripe();
  const [previous] = await stripeRows(userId);
  // Made before paying, and the same one on a second try (Stripe keeps the key 24 hours).
  const customer =
    previous?.customerId ??
    (
      await stripe.customers.create(
        { metadata: { userId } },
        { idempotencyKey: `chatlds-customer-${userId}` }
      )
    ).id;
  const { data: subscriptions } = await stripe.subscriptions.list({ customer });
  const live = subscriptions.find((sub) => ENTITLED_STATUSES.has(sub.status));
  if (live) {
    await syncSubscription(live.id);
    return null;
  }

  const { url } = await stripe.checkout.sessions.create({
    mode: "subscription",
    managed_payments: { enabled: true },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "eur",
          unit_amount: PRO_PRICE_CENTS[period],
          tax_behavior: "inclusive",
          recurring: { interval: period },
          // AI as a service, cloud based, personal use: eligible for Managed Payments (since June 2026).
          product_data: { name: "ChatLDS Pro", tax_code: "txcd_10105001" },
        },
      },
    ],
    customer,
    subscription_data: { metadata: { userId } },
    success_url: `${origin}/api/billing/stripe/checkout?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/billing`,
  });
  return url;
}

/** Back from a paid checkout: don't make the user wait for the webhook. */
export async function syncCheckout(sessionId: string) {
  const { subscription } = await getStripe().checkout.sessions.retrieve(sessionId);
  if (subscription) {
    await syncSubscription(typeof subscription === "string" ? subscription : subscription.id);
  }
}

/** Stripe's page to cancel, change card and download invoices. Null without a customer. */
export async function portalUrl(userId: string, origin: string) {
  const rows = await stripeRows(userId);
  const row = rows.find((r) => isStripeEntitled(r)) ?? rows[0];
  if (!row) return null;
  const { url } = await getStripe().billingPortal.sessions.create({
    customer: row.customerId,
    return_url: `${origin}/billing`,
  });
  return url;
}

/** Cancels at once, with no refund, before an account is deleted. Throws if one may still renew. */
export async function cancelStripe(
  rows: StripeSubscription[],
  cancel = (id: string): Promise<unknown> => getStripe().subscriptions.cancel(id)
) {
  for (const row of rows) {
    if (ENDED_STATUSES.has(row.status)) continue;
    await cancel(row.subscriptionId).catch((err: { code?: string }) => {
      // Already cancelled, with the webhook missed.
      if (err.code !== "resource_missing") throw err;
    });
  }
}
