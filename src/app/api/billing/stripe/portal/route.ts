import { auth } from "@clerk/nextjs/server";
import { portalUrl } from "@/lib/billing/stripe";

export const runtime = "nodejs";

// POST /api/billing/stripe/portal: the Stripe page to manage a website subscription.
export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const url = await portalUrl(userId, new URL(req.url).origin);
  return url
    ? Response.json({ url })
    : Response.json({ error: "no_subscription" }, { status: 404 });
}
