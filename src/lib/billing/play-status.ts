import type { BillingEntitlements } from "./entitlements";

/**
 * Which line the billing page shows for the user's Google Play subscription.
 * `source` says whether it grants Pro: the same state reads differently if not.
 */
export function playStatus(
  source: BillingEntitlements["source"],
  { state, autoRenewing }: NonNullable<BillingEntitlements["play"]>
) {
  if (source === "play" || source === "both") {
    if (state === "SUBSCRIPTION_STATE_IN_GRACE_PERIOD") return "grace";
    return autoRenewing && state !== "SUBSCRIPTION_STATE_CANCELED" ? "renews" : "ends";
  }
  if (state === "SUBSCRIPTION_STATE_ON_HOLD") return "onHold";
  if (state === "SUBSCRIPTION_STATE_PAUSED") return "paused";
  if (state === "SUBSCRIPTION_STATE_PENDING") return "pending";
  return "inactive";
}

/**
 * False for a free user whose Google Play subscription is on hold, paused or
 * pending, or couldn't be looked up: it can still charge them, so a web checkout
 * could bill them twice.
 */
export function offersWebCheckout({
  source,
  play,
  playUnknown,
}: Pick<BillingEntitlements, "source" | "play" | "playUnknown">) {
  // With Pro there is no checkout to hide, and web Pro keeps its manage button.
  if (source !== null) return true;
  if (playUnknown) return false;
  return !play || !["onHold", "paused", "pending"].includes(playStatus(source, play));
}

/**
 * Whether the Clerk account window keeps its subscription buttons. "Switch plans"
 * there sells Pro past the check above, and shares its Clerk element key with
 * "Manage", so only someone with a web plan to manage gets either.
 */
export function hasWebPlan(
  entitlements: Pick<BillingEntitlements, "source" | "subscription"> | null
) {
  if (!entitlements) return false;
  const { source, subscription } = entitlements;
  // A past-due web plan can read as free, and still has to be cancellable.
  return source === "web" || source === "both" || subscription.status === "past_due";
}
