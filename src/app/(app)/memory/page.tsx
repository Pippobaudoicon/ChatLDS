import { requireUserId } from "@/lib/auth/user";
import { MemoryPageClient } from "@/components/memory/MemoryPageClient";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import { getUserMemorySnapshot } from "@/lib/memory/conversation-memory";

export default async function MemoryPage() {
  const userId = await requireUserId("/memory");

  const [snapshot, entitlements] = await Promise.all([
    getUserMemorySnapshot(userId),
    getBillingEntitlements(userId),
  ]);

  return <MemoryPageClient snapshot={snapshot} isPro={entitlements.isPro} />;
}
