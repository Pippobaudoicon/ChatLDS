import {
  getBillingEntitlements,
  getConfiguredProPlanIds,
  getConfiguredProPlanSlugs,
} from "./entitlements";
import { getBillingUsageSummary } from "./usage";

/** The body of GET /api/billing/subscription and POST /api/billing/play/verify. */
export async function getBillingOverview(userId: string, hasPlan: (plan: string) => boolean) {
  const entitlements = await getBillingEntitlements(userId, { hasPlan });
  const usage = await getBillingUsageSummary(userId, entitlements);

  return {
    ...entitlements,
    usage,
    usageAvailable: usage.chat.available || usage.search.available,
    configuredPlans: {
      ids: getConfiguredProPlanIds(),
      slugs: getConfiguredProPlanSlugs(),
    },
  };
}
