import { createHash, timingSafeEqual } from "node:crypto";
import { logPlayError, PLAY_PACKAGE_NAME, PlayError, syncPurchase } from "@/lib/billing/play";

export const runtime = "nodejs";

type DeveloperNotification = {
  packageName?: string;
  subscriptionNotification?: { purchaseToken?: string };
  // productType 1 = subscription, 2 = one-time product.
  voidedPurchaseNotification?: { purchaseToken?: string; productType?: number };
};

const digest = (value: string) => createHash("sha256").update(value).digest();

function decode(envelope: unknown): DeveloperNotification | null {
  const data = (envelope as { message?: { data?: unknown } } | null)?.message?.data;
  if (typeof data !== "string") return null;
  try {
    return JSON.parse(Buffer.from(data, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

// POST /api/billing/play/rtdn?secret=…: Google Play real-time developer
// notifications, pushed by Pub/Sub. No Clerk auth, only the shared secret. The
// message is just a hint: the purchase is always refetched from Google, so even a
// forged one can't grant anything. Any 2xx acknowledges it; anything else makes
// Pub/Sub redeliver.
export async function POST(req: Request) {
  const expected = process.env.PLAY_RTDN_SECRET;
  const given = new URL(req.url).searchParams.get("secret") ?? "";
  if (!expected || !timingSafeEqual(digest(given), digest(expected))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const notification = decode(await req.json().catch(() => null));
  const voided = notification?.voidedPurchaseNotification;
  const token =
    notification?.packageName === PLAY_PACKAGE_NAME
      ? (notification.subscriptionNotification?.purchaseToken ??
        (voided?.productType === 1 ? voided.purchaseToken : undefined))
      : undefined;
  // Test messages, other apps, one-time products and unreadable payloads.
  if (typeof token !== "string" || !token) return new Response(null, { status: 204 });

  try {
    await syncPurchase(token);
  } catch (error) {
    logPlayError("rtdn", error);
    // A token Google rejects will not get better; everything else is retried.
    if (!(error instanceof PlayError && error.code === "unknown_product")) {
      return new Response(null, { status: 500 });
    }
  }
  return new Response(null, { status: 204 });
}
