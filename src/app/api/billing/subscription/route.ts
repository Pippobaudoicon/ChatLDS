import { getViewer } from "@/lib/auth/guest";
import { clearBillingEntitlementsCache } from "@/lib/billing/entitlements";
import { getBillingOverview } from "@/lib/billing/overview";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { userId, has } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  if (new URL(request.url).searchParams.get("refresh") === "1") {
    clearBillingEntitlementsCache(userId);
  }

  return Response.json(await getBillingOverview(userId, (plan) => has({ plan })));
}
