import { auth } from "@clerk/nextjs/server";
import { badRequestFromZod, playVerifySchema } from "@/lib/api/validation";
import { getBillingOverview } from "@/lib/billing/overview";
import { logPlayError, PlayError, syncPurchase } from "@/lib/billing/play";

export const runtime = "nodejs";

const STATUS: Record<PlayError["code"], number> = {
  unknown_product: 400,
  owned_by_other_account: 409,
  not_configured: 503,
  google: 502,
};

// POST /api/billing/play/verify { purchaseToken }: the app hands over a Google
// Play purchase; the server checks it with Google, stores it for this account and
// acknowledges it. Idempotent. Real users only (guests have no account).
export async function POST(req: Request) {
  const { userId, has } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body = playVerifySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return badRequestFromZod(body.error);

  try {
    await syncPurchase(body.data.purchaseToken, userId);
    return Response.json(await getBillingOverview(userId, (plan) => has({ plan })));
  } catch (error) {
    logPlayError("verify", error);
    // Codes only: Google's error body never reaches the client.
    return error instanceof PlayError
      ? Response.json({ error: error.code }, { status: STATUS[error.code] })
      : Response.json({ error: "internal" }, { status: 500 });
  }
}
