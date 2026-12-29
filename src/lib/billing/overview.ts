import { getBillingEntitlements, PRO_PLAN } from "./entitlements";
import { getBillingUsageSummary } from "./limits";
import { isPlayConfigured } from "./play";

/** The body of GET /api/billing/subscription and POST /api/billing/play/verify. */
export async function getBillingOverview(userId: string) {
  const entitlements = await getBillingEntitlements(userId);
  const usage = await getBillingUsageSummary(userId, entitlements);
  const { source, ...rest } = entitlements;

  return {
    ...rest,
    lookupFailed: undefined, // for the web billing page; JSON drops it
    // The Android app offers Play purchases only when `source` is present: leave it
    // out while `verify` would answer 503.
    ...(isPlayConfigured() && { source }),
    usage,
    usageAvailable: usage.chat.available || usage.search.available,
    configuredPlans: { ids: [PRO_PLAN], slugs: [PRO_PLAN] },
  };
}
