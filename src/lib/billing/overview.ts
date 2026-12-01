import {
  getBillingEntitlements,
  getConfiguredProPlanIds,
  getConfiguredProPlanSlugs,
} from "./entitlements";
import { isPlayConfigured } from "./play";
import { getBillingUsageSummary } from "./usage";

/** The body of GET /api/billing/subscription and POST /api/billing/play/verify. */
export async function getBillingOverview(userId: string, hasPlan: (plan: string) => boolean) {
  const entitlements = await getBillingEntitlements(userId, { hasPlan });
  const usage = await getBillingUsageSummary(userId, entitlements);
  const { source, ...rest } = entitlements;

  return {
    ...rest,
    playUnknown: undefined, // for the web billing page; JSON drops it
    // The Android app offers Play purchases only when `source` is present: leave it
    // out while `verify` would answer 503.
    ...(isPlayConfigured() && { source }),
    usage,
    usageAvailable: usage.chat.available || usage.search.available,
    configuredPlans: {
      ids: getConfiguredProPlanIds(),
      slugs: getConfiguredProPlanSlugs(),
    },
  };
}
