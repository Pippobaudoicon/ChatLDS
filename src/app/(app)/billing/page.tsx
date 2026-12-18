import { auth } from "@clerk/nextjs/server";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import { getBillingUsageSummary } from "@/lib/billing/usage";
import { BillingPageClient } from "@/components/billing/BillingPageClient";

export default async function BillingPage() {
  const { userId } = await auth.protect();

  const entitlements = await getBillingEntitlements(userId);
  const usage = await getBillingUsageSummary(userId, entitlements);

  return <BillingPageClient entitlements={entitlements} usage={usage} />;
}
