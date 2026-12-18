import { getUserId } from "@/lib/auth/user";
import { badRequestFromZod, stripeCheckoutSchema } from "@/lib/api/validation";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import { offersWebCheckout } from "@/lib/billing/play-status";
import { checkoutUrl, isStripeConfigured, syncCheckout } from "@/lib/billing/stripe";

export const runtime = "nodejs";

// POST /api/billing/stripe/checkout { period }: the Stripe Checkout page to open.
export async function POST(req: Request) {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body = stripeCheckoutSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return badRequestFromZod(body.error);

  if (!isStripeConfigured()) return Response.json({ error: "not_configured" }, { status: 503 });

  // Nobody pays twice: not with Pro already, nor with a Play subscription on hold.
  const entitlements = await getBillingEntitlements(userId);
  try {
    const url =
      entitlements.isPro || !offersWebCheckout(entitlements)
        ? null
        : await checkoutUrl(userId, body.data.period, new URL(req.url).origin);
    return url
      ? Response.json({ url })
      : Response.json({ error: "already_subscribed" }, { status: 409 });
  } catch (error) {
    console.error("[stripe] checkout failed", error);
    return Response.json({ error: "stripe" }, { status: 502 });
  }
}

// GET …?session_id=: where Stripe sends the browser after paying. Stores the
// subscription, then opens /billing. Needs no sign-in: the owner is read from
// Stripe, never from the request.
export async function GET(req: Request) {
  const { searchParams, origin } = new URL(req.url);
  const sessionId = searchParams.get("session_id");
  if (sessionId?.startsWith("cs_")) {
    // The webhook stores it too.
    await syncCheckout(sessionId).catch((err) => console.error("[stripe] return failed", err));
  }
  return Response.redirect(`${origin}/billing`, 303);
}
