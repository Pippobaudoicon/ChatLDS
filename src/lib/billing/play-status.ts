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
 * pending, or whose subscriptions couldn't be looked up: one can still charge them,
 * so a web checkout could bill them twice.
 */
export function offersWebCheckout({
  source,
  play,
  lookupFailed,
}: Pick<BillingEntitlements, "source" | "play" | "lookupFailed">) {
  // With Pro there is no checkout to hide, and web Pro keeps its manage button.
  if (source !== null) return true;
  if (lookupFailed) return false;
  return !play || !["onHold", "paused", "pending"].includes(playStatus(source, play));
}
