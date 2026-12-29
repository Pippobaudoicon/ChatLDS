import { getUserId } from "@/lib/auth/user";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import {
  getUserMemorySnapshot,
  refreshUserMemory,
} from "@/lib/memory/conversation-memory";
import { limitRoute } from "@/lib/chat/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 180;

export async function GET() {
  const userId = await getUserId();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const snapshot = await getUserMemorySnapshot(userId);

  return Response.json(snapshot, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(req: Request) {
  const userId = await getUserId();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  // Manual refresh is a Pro feature — free users' memory still updates via the
  // cron job, they just can't trigger (and spam) it by hand.
  const entitlements = await getBillingEntitlements(userId);
  if (!entitlements.capabilities.refreshMemory) {
    return Response.json(
      { error: "Manual memory refresh is a Pro feature", plan: entitlements.plan, upgradeUrl: "/billing" },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const limited = await limitRoute(req, userId, "memory-refresh", { user: 10 });
  if (limited) return limited;

  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "true";
  const result = await refreshUserMemory(userId, {
    force,
    forcePeriods: force,
  });
  const snapshot = await getUserMemorySnapshot(userId);

  return Response.json(
    { result, snapshot },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
