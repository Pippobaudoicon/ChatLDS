/**
 * Google Play Billing, server side: the Play Developer API calls and the one
 * function that turns a purchase token into a rag_play_subscriptions row.
 * Google is the source of truth: every sync refetches the purchase.
 *
 * API shapes: androidpublisher v3 purchases.subscriptionsv2.get / .cancel and
 * purchases.subscriptions.acknowledge; service-account OAuth (RS256 JWT grant).
 */
import { createHash, createSign } from "node:crypto";
import { and, eq, lte, sql } from "drizzle-orm";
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

/**
 * What may be logged about a failed Play step: never an error message, which can
 * hold the purchase token (drizzle puts the query parameters in it).
 */
export function logPlayError(where: string, error: unknown): void {
  const { code, status, name, cause } = (error ?? {}) as {
    code?: string;
    status?: number;
    name?: string;
    cause?: { code?: string };
  };
  console.error(`[play] ${where} failed`, { code: code ?? cause?.code, status, name });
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
  // Errors carry only the status: the URL holds the purchase token, and Google's
  // body can quote it.
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }).catch((err) => {
    throw new PlayError("google", `Google request failed: ${(err as Error).name}`);
  });
  const body = await res.text();
  if (!res.ok) {
    // A rotated or revoked key must not keep failing for the token's cache life.
    if (res.status === 401) cachedToken = null;
    throw new PlayError("google", `Google ${res.status}`, res.status);
  }
  return (body ? JSON.parse(body) : {}) as T;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

function serviceAccountKey() {
  try {
    const key = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || "{}");
    if (key?.client_email && key.private_key) {
      return key as { client_email: string; private_key: string };
    }
  } catch {
    // Reported as not configured, without echoing the secret.
  }
  return null;
}

export const isPlayConfigured = () => serviceAccountKey() !== null;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;

  const key = serviceAccountKey();
  if (!key) throw new PlayError("not_configured");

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
  }).catch((err: PlayError) => {
    // No status: a refused key (400) must not read as a refused purchase token.
    throw new PlayError("google", `OAuth: ${err.message}`);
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

/** `resubscriberId` stamps the account hash; Google allows it only on resubscriptions. */
async function acknowledgeSubscription(token: string, resubscriberId?: string): Promise<void> {
  const ack = (body: object) =>
    publisher(
      `subscriptions/${PLAY_PRODUCT_ID}/tokens/${encodeURIComponent(token)}:acknowledge`,
      body
    );
  if (!resubscriberId) return void (await ack({}));
  const externalAccountIds = { obfuscatedAccountId: accountHash(resubscriberId) };
  await ack({ externalAccountIds }).catch((err: PlayError) => {
    // A refused stamp must not leave the purchase unacknowledged (refunded after 3 days).
    if (!isClientError(err)) throw err;
    return ack({});
  });
}

const isClientError = (err: PlayError) => !!err.status && err.status >= 400 && err.status < 500;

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

// Google keeps the user entitled through its silent grace period (up to 24h),
// where the state stays ACTIVE and the expiry is not extended.
const SILENT_GRACE_MS = 24 * 60 * 60 * 1000;
// A paid period that ended this recently is refetched (a missed notification).
const REFRESH_LAPSED_MS = 7 * 24 * 60 * 60 * 1000;
// Page loads wait on that refetch no longer than this.
const REFRESH_WAIT_MS = 3_000;

export function isEntitled(row: PlaySubscription, now = Date.now()): boolean {
  if (!row.entitledUntil) return false;
  const silentGrace =
    row.state === "SUBSCRIPTION_STATE_ACTIVE" && row.autoRenewing ? SILENT_GRACE_MS : 0;
  return row.entitledUntil.getTime() + silentGrace > now;
}

// ponytail: a parameter of syncPurchase only so the test can use an in-memory one.
export function playStore(db = getDb()) {
  const t = playSubscriptions;
  return {
    find: async (token: string): Promise<PlaySubscription | undefined> =>
      (await db.select().from(t).where(eq(t.purchaseToken, token)).limit(1))[0],
    findByUser: async (userId: string): Promise<PlaySubscription[]> =>
      db.select().from(t).where(eq(t.clerkUserId, userId)),
    findByHash: async (hash: string): Promise<PlaySubscription | undefined> =>
      (await db.select().from(t).where(eq(t.accountHash, hash)).limit(1))[0],
    // Returns nothing when the token already belongs to someone else ("first
    // claim wins", also between concurrent requests) or when the stored snapshot
    // was fetched after this one (`updatedAt` is the fetch time).
    save: async (
      row: NewPlaySubscription & { updatedAt: Date }
    ): Promise<PlaySubscription | undefined> =>
      (
        await db
          .insert(t)
          .values(row)
          .onConflictDoUpdate({
            target: t.purchaseToken,
            set: {
              ...row,
              entitledUntil: sql`case when ${t.replacedBy} is null then excluded.entitled_until end`,
            },
            setWhere: and(eq(t.clerkUserId, row.clerkUserId), lte(t.updatedAt, row.updatedAt)),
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
  const fetchedAt = new Date();
  const purchase = await getSubscription(token).catch((err: PlayError) => {
    // Not a subscription token of this app, or one expired long ago: retrying is useless.
    // A 404 stays `google`: it can be our setup (app unknown to Play), so it is retried.
    throw [400, 410].includes(err.status ?? 0)
      ? new PlayError("unknown_product", err.message, err.status)
      : err;
  });
  const item = latestItem(purchase);
  if (!item) throw new PlayError("unknown_product");
  const state = purchase.subscriptionState ?? "SUBSCRIPTION_STATE_UNSPECIFIED";

  const row = await store.find(token);
  const ownHash = purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  const outOfApp = purchase.outOfAppPurchaseContext;
  const previousToken = purchase.linkedPurchaseToken ?? outOfApp?.expiredPurchaseToken;
  const expiredHash = outOfApp?.expiredExternalAccountIdentifiers?.obfuscatedExternalAccountId;
  // Whoever held the subscription this one continues.
  const previous =
    (previousToken ? await store.find(previousToken) : undefined) ??
    (expiredHash ? await store.findByHash(expiredHash) : undefined);

  // Ownership: a stored token keeps its user; a new one must match the account
  // id set at purchase; without one, it stays with the previous holder; else the
  // first claim wins.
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
  if (!owner && ownHash) owner = (await store.findByHash(ownHash))?.clerkUserId;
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
    updatedAt: fetchedAt,
  };
  const saved = await store.save(record);
  if (!saved) {
    // Either another user claimed it first, or a newer sync already stored it.
    const current = await store.find(token);
    if (current?.clerkUserId !== owner) throw new PlayError("owned_by_other_account");
    return current;
  }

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
    await acknowledgeSubscription(token, outOfApp && !ownHash ? owner : undefined).catch(
      async (err: PlayError) => {
        // A verify and a notification can race: fine if the other one got there.
        if (!isClientError(err)) throw err;
        const { acknowledgementState } = await getSubscription(token);
        if (acknowledgementState !== "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED") throw err;
      }
    );
    return (await store.save({ ...record, acknowledged: true })) ?? saved;
  }
  return saved;
}

/**
 * The user's subscriptions, after refetching any whose paid period ended in the
 * last 7 days without a notification. A failed or slow refetch keeps the stored
 * row; a slow one is left running.
 */
export async function refreshedPlayRows(userId: string, store = playStore()) {
  const rows = await store.findByUser(userId);
  const now = Date.now();
  const lapsed = rows.filter((row) => {
    const until = row.entitledUntil?.getTime();
    return until !== undefined && until <= now && until > now - REFRESH_LAPSED_MS;
  });
  if (lapsed.length === 0) return rows;
  const refetch = Promise.all(
    lapsed.map((row) =>
      syncPurchase(row.purchaseToken, undefined, store).catch((err) => logPlayError("refresh", err))
    )
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([refetch, new Promise((done) => (timer = setTimeout(done, REFRESH_WAIT_MS)))]);
  clearTimeout(timer);
  return store.findByUser(userId);
}

// A pending purchase has charged nothing, and unacknowledged it is refunded.
const NOT_RENEWABLE = /_(EXPIRED|PENDING|PENDING_PURCHASE_CANCELED)$/;

/**
 * Stops every future payment before an account is deleted (no refund). Throws if
 * a subscription might still renew.
 */
export async function cancelRenewable(rows: PlaySubscription[]): Promise<void> {
  // 410: expired more than 60 days ago, so Google has already forgotten it.
  const gone = (err: PlayError) => {
    if (err.status !== 410) throw err;
    return null;
  };
  for (const row of rows) {
    if (row.replacedBy || !row.autoRenewing || NOT_RENEWABLE.test(row.state)) continue;
    await cancelSubscription(row.purchaseToken).catch(async (err: PlayError) => {
      if (err.status === 410) return;
      // It may have ended with the notification missed: ask before giving up.
      const now = await getSubscription(row.purchaseToken).catch(gone);
      const renews =
        now &&
        latestItem(now)?.autoRenewingPlan?.autoRenewEnabled &&
        !NOT_RENEWABLE.test(now.subscriptionState ?? "");
      if (renews) throw err;
    });
  }
}
