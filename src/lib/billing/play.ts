/**
 * Google Play Billing, server side: the Play Developer API calls and the one
 * function that turns a purchase token into a rag_play_subscriptions row.
 * Google is the source of truth: every sync refetches the purchase.
 *
 * API shapes: androidpublisher v3 purchases.subscriptionsv2.get / .cancel and
 * purchases.subscriptions.acknowledge; service-account OAuth (RS256 JWT grant).
 */
import { createHash, createSign } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  playSubscriptions,
  type NewPlaySubscription,
  type PlaySubscription,
} from "@/lib/db/schema";

export const PLAY_PACKAGE_NAME = "it.chatlds.app";
export const PLAY_PRODUCT_ID = "chatlds_pro";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const PURCHASES_URL = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PLAY_PACKAGE_NAME}/purchases`;
// Google access tokens live 60 minutes.
const TOKEN_CACHE_MS = 55 * 60 * 1000;

export class PlayError extends Error {
  constructor(
    readonly code: "not_configured" | "unknown_product" | "owned_by_other_account" | "google",
    message: string = code,
    /** Google's HTTP status, for `google` errors that got a response. */
    readonly status?: number
  ) {
    super(message);
  }
}

/** The fields of SubscriptionPurchaseV2 used here. */
export type PlayPurchase = {
  subscriptionState?: string;
  acknowledgementState?: string;
  linkedPurchaseToken?: string;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  // Resubscription from the Play Store after expiry; gone once acknowledged.
  outOfAppPurchaseContext?: {
    expiredPurchaseToken?: string;
    expiredExternalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  };
  lineItems?: {
    productId?: string;
    expiryTime?: string;
    offerDetails?: { basePlanId?: string };
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
  }[];
};

/** What the app passes to BillingFlowParams.setObfuscatedAccountId (64 chars). */
export function accountHash(userId: string): string {
  return createHash("sha256").update(userId).digest("hex");
}

async function googleFetch<T>(url: string, init: RequestInit): Promise<T> {
  // The URL holds the purchase token, so it stays out of error messages.
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }).catch((err) => {
    throw new PlayError("google", `Google request failed: ${(err as Error).message}`);
  });
  const body = await res.text();
  if (!res.ok) {
    throw new PlayError("google", `Google ${res.status}: ${body.slice(0, 300)}`, res.status);
  }
  return (body ? JSON.parse(body) : {}) as T;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;

  let key: { client_email?: string; private_key?: string } = {};
  try {
    key = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || "{}");
  } catch {
    // Reported as not configured below, without echoing the secret.
  }
  if (!key?.client_email || !key.private_key) throw new PlayError("not_configured");

  const iat = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: "RS256", typ: "JWT" },
    { iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key, "base64url");

  const { access_token } = await googleFetch<{ access_token: string }>(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
  });
  cachedToken = { value: access_token, expiresAt: Date.now() + TOKEN_CACHE_MS };
  return access_token;
}

async function publisher<T>(path: string, body?: object): Promise<T> {
  return googleFetch<T>(`${PURCHASES_URL}/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${await accessToken()}`,
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
}

function getSubscription(token: string): Promise<PlayPurchase> {
  return publisher(`subscriptionsv2/tokens/${encodeURIComponent(token)}`);
}

async function acknowledgeSubscription(token: string): Promise<void> {
  await publisher(
    `subscriptions/${PLAY_PRODUCT_ID}/tokens/${encodeURIComponent(token)}:acknowledge`,
    {}
  );
}

/** Stops future payments; access lasts until the current expiry. No refund. */
export async function cancelSubscription(token: string): Promise<void> {
  await publisher(`subscriptionsv2/tokens/${encodeURIComponent(token)}:cancel`, {
    cancellationContext: { cancellationType: "DEVELOPER_REQUESTED_STOP_PAYMENTS" },
  });
}

// CANCELED means "won't renew" and keeps access until expiry; Google extends the
// expiry during the grace period. Every other state grants nothing.
const ENTITLED_STATES = new Set([
  "SUBSCRIPTION_STATE_ACTIVE",
  "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
  "SUBSCRIPTION_STATE_CANCELED",
]);

type LineItem = NonNullable<PlayPurchase["lineItems"]>[number];

const expiryMs = (item: LineItem) => (item.expiryTime ? Date.parse(item.expiryTime) : 0);

/** Our product's line item that expires last. */
function latestItem(purchase: PlayPurchase): LineItem | undefined {
  return purchase.lineItems
    ?.filter((item) => item.productId === PLAY_PRODUCT_ID)
    .sort((a, b) => expiryMs(b) - expiryMs(a))[0];
}

/** May be in the past (a cancellation after account hold): compare with now. */
export function entitledUntil(purchase: PlayPurchase): Date | null {
  const item = latestItem(purchase);
  return item?.expiryTime && ENTITLED_STATES.has(purchase.subscriptionState ?? "")
    ? new Date(item.expiryTime)
    : null;
}

// ponytail: a parameter of syncPurchase only so the test can use an in-memory one.
export function playStore(db = getDb()) {
  const t = playSubscriptions;
  return {
    find: async (token: string): Promise<PlaySubscription | undefined> =>
      (await db.select().from(t).where(eq(t.purchaseToken, token)).limit(1))[0],
    findByHash: async (hash: string): Promise<PlaySubscription | undefined> =>
      (await db.select().from(t).where(eq(t.accountHash, hash)).limit(1))[0],
    // Returns nothing when the token already belongs to someone else, so "first
    // claim wins" also holds between concurrent requests.
    save: async (row: NewPlaySubscription): Promise<PlaySubscription | undefined> =>
      (
        await db
          .insert(t)
          .values(row)
          .onConflictDoUpdate({
            target: t.purchaseToken,
            set: {
              ...row,
              entitledUntil: sql`case when ${t.replacedBy} is null then excluded.entitled_until end`,
              updatedAt: new Date(),
            },
            setWhere: eq(t.clerkUserId, row.clerkUserId),
          })
          .returning()
      )[0],
    retire: async (token: string, replacedBy: string) => {
      await db.update(t).set({ replacedBy, entitledUntil: null }).where(eq(t.purchaseToken, token));
    },
  };
}

/**
 * Refetches a purchase from Google, stores it and acknowledges it if it grants
 * access. `userId` is the signed-in caller; omit it for server-side triggers
 * (RTDN), which return null when no user can be attributed. Idempotent.
 */
export async function syncPurchase(token: string, userId?: string, store = playStore()) {
  const purchase = await getSubscription(token);
  const item = latestItem(purchase);
  if (!item) throw new PlayError("unknown_product");
  const state = purchase.subscriptionState ?? "SUBSCRIPTION_STATE_UNSPECIFIED";

  const row = await store.find(token);
  const ownHash = purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  const outOfApp = purchase.outOfAppPurchaseContext;
  const previousToken = purchase.linkedPurchaseToken ?? outOfApp?.expiredPurchaseToken;
  const previous = previousToken ? await store.find(previousToken) : undefined;

  // Ownership: a stored token keeps its user; a new one must match the account
  // id set at purchase; without one, it stays with the token it replaces; else
  // the first claim wins.
  if (
    userId &&
    ((row && row.clerkUserId !== userId) ||
      (ownHash
        ? ownHash !== accountHash(userId)
        : !row && previous && previous.clerkUserId !== userId))
  ) {
    throw new PlayError("owned_by_other_account");
  }

  let owner = userId ?? row?.clerkUserId;
  if (!owner && previous && (!ownHash || ownHash === accountHash(previous.clerkUserId))) {
    owner = previous.clerkUserId;
  }
  const hash = ownHash ?? outOfApp?.expiredExternalAccountIdentifiers?.obfuscatedExternalAccountId;
  if (!owner && hash) owner = (await store.findByHash(hash))?.clerkUserId;
  if (!owner) {
    console.warn("Play purchase not attributed to a user", { state });
    return null;
  }

  const record = {
    purchaseToken: token,
    clerkUserId: owner,
    accountHash: accountHash(owner),
    productId: PLAY_PRODUCT_ID,
    basePlanId: item.offerDetails?.basePlanId ?? null,
    state,
    expiresAt: item.expiryTime ? new Date(item.expiryTime) : null,
    entitledUntil: entitledUntil(purchase),
    autoRenewing: item.autoRenewingPlan?.autoRenewEnabled === true,
    acknowledged: purchase.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
  };
  const saved = await store.save(record);
  if (!saved) throw new PlayError("owned_by_other_account");

  // A pending (or abandoned) plan change leaves the old subscription in force.
  if (previousToken && !/_(PENDING|UNSPECIFIED)/.test(state)) {
    await store.retire(previousToken, token);
  }

  // Google refunds anything not acknowledged within 3 days. That includes a
  // purchase already cancelled but still running.
  if (
    purchase.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING" &&
    saved.entitledUntil &&
    saved.entitledUntil.getTime() > Date.now()
  ) {
    await acknowledgeSubscription(token);
    return (await store.save({ ...record, acknowledged: true })) ?? saved;
  }
  return saved;
}
