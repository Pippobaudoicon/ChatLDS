import { requireUserId } from "@/lib/auth/user";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import { getBillingUsageSummary } from "@/lib/billing/limits";
import { planLimits } from "@/lib/billing/plan-limits";
import { BillingPageClient } from "@/components/billing/BillingPageClient";

export default async function BillingPage() {
  const userId = await requireUserId("/billing");

  const entitlements = await getBillingEntitlements(userId);
  const usage = await getBillingUsageSummary(userId, entitlements);

  return <BillingPageClient entitlements={entitlements} usage={usage} plans={await planLimits()} />;
}
