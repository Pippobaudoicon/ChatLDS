import type Stripe from "stripe";
import { getStripe, isStripeConfigured, syncSubscription } from "@/lib/billing/stripe";

export const runtime = "nodejs";

// POST /api/billing/stripe/webhook: customer.subscription.* events. No user auth,
// only Stripe's signature. Anything but a 2xx makes Stripe send it again.
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !isStripeConfigured()) return new Response("Not configured", { status: 503 });

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(
      await req.text(),
      req.headers.get("stripe-signature") ?? "",
      secret
    );
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }

  if (event.type.startsWith("customer.subscription.")) {
    try {
      await syncSubscription((event.data.object as Stripe.Subscription).id);
    } catch (error) {
      console.error("[stripe] webhook failed", error);
      return new Response(null, { status: 500 });
    }
  }
  return new Response(null, { status: 204 });
}
