import { getViewer } from "@/lib/auth/guest";
import { getBillingOverview } from "@/lib/billing/overview";

export const runtime = "nodejs";

// Released apps may send ?refresh=1: nothing is cached any more, so it is ignored.
export async function GET() {
  const { userId } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  return Response.json(await getBillingOverview(userId));
}
