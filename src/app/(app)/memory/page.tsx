import { auth } from "@clerk/nextjs/server";
import { MemoryPageClient } from "@/components/memory/MemoryPageClient";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import { getUserMemorySnapshot } from "@/lib/memory/conversation-memory";

export default async function MemoryPage() {
  const { userId } = await auth.protect();

  const [snapshot, entitlements] = await Promise.all([
    getUserMemorySnapshot(userId),
    getBillingEntitlements(userId),
  ]);

  return <MemoryPageClient snapshot={snapshot} isPro={entitlements.isPro} />;
}
