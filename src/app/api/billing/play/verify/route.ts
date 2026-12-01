import { auth } from "@clerk/nextjs/server";
import { badRequestFromZod, playVerifySchema } from "@/lib/api/validation";
import { getBillingOverview } from "@/lib/billing/overview";
import { logPlayError, PlayError, syncPurchase } from "@/lib/billing/play";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";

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
    // Every call spends Google API quota, which notifications and acknowledges need.
    // Generous: the app verifies on start and on every foreground while not Pro.
    const limit = await getSlidingWindowRateLimit("play-verify", 120, "1 h")?.limit(userId);
    if (limit && !limit.success) {
      const retryAfter = Math.max(1, Math.ceil((limit.reset - Date.now()) / 1000));
      return Response.json(
        { error: "rate_limited", reset: limit.reset },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }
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
