import { getUserId } from "@/lib/auth/user";
import { isStripeConfigured, portalUrl } from "@/lib/billing/stripe";

export const runtime = "nodejs";

// POST /api/billing/stripe/portal: the Stripe page to manage a website subscription.
export async function POST(req: Request) {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  if (!isStripeConfigured()) return Response.json({ error: "not_configured" }, { status: 503 });

  try {
    const url = await portalUrl(userId, new URL(req.url).origin);
    return url
      ? Response.json({ url })
      : Response.json({ error: "no_subscription" }, { status: 404 });
  } catch (error) {
    console.error("[stripe] portal failed", error);
    return Response.json({ error: "stripe" }, { status: 502 });
  }
}
