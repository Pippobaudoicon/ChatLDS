/**
 * Google Play Billing core (src/lib/billing/play.ts): entitlement per state,
 * acknowledge, ownership, replaced tokens, and the request shapes. Google is a
 * stubbed fetch answering from fixtures/play-purchases.json; the database is an
 * in-memory store, plus a check of the real store's upsert SQL.
 *
 * Run: `pnpm run test:play-billing`
 */
import { createVerify, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { POST as rtdn } from "@/app/api/billing/play/rtdn/route";
import { getBillingEntitlements, getSessionEntitlements } from "@/lib/billing/entitlements";
import { getBillingOverview } from "@/lib/billing/overview";
import {
  accountHash,
  cancelSubscription,
  isEntitled,
  playStore,
  PlayError,
  refreshedPlayRows,
  syncPurchase,
  type PlayPurchase,
} from "@/lib/billing/play";
import { offersWebCheckout, playStatus } from "@/lib/billing/play-status";
import * as schema from "@/lib/db/schema";
import { captureConsole } from "./capture-console";

// Build env (Vercel Preview) may carry Stripe keys; billingConfigured must depend on Play only here.
delete process.env.STRIPE_SECRET_KEY;
delete process.env.STRIPE_WEBHOOK_SECRET;

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

const fixtures: Record<string, PlayPurchase> = JSON.parse(
  readFileSync(new URL("./fixtures/play-purchases.json", import.meta.url), "utf8").replaceAll(
    "$HASH_A",
    accountHash("user_a")
  )
);

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

// Fake Google: purchases by token; records every request. The *Reply overrides
// fake failures.
let tokenReply: (() => Response) | undefined;
let getReply: (() => Response) | undefined;
let ackReply = () => new Response(null);
const purchases: Record<string, PlayPurchase> = {};
const requests: { method: string; url: string; auth: string | null; body: string }[] = [];
globalThis.fetch = async (input, init) => {
  const url = String(input);
  requests.push({
    method: init?.method ?? "GET",
    url,
    auth: new Headers(init?.headers).get("authorization"),
    body: String(init?.body ?? ""),
  });
  if (url === "https://oauth2.googleapis.com/token") {
    return tokenReply?.() ?? Response.json({ access_token: "access", expires_in: 3600 });
  }
  if (!url.includes("androidpublisher")) throw new Error("no network in this test");
  if (url.endsWith(":acknowledge")) return ackReply();
  if (getReply) return getReply();
  if (url.endsWith(":cancel")) return Response.json({});
  const purchase = purchases[decodeURIComponent(url.split("/tokens/")[1])];
  return purchase ? Response.json(purchase) : new Response("gone", { status: 410 });
};

type Store = NonNullable<Parameters<typeof syncPurchase>[2]>;
type Row = Awaited<ReturnType<Store["find"]>>;

function memoryStore() {
  const rows = new Map<string, NonNullable<Row>>();
  const store: Store = {
    find: async (token) => rows.get(token),
    findByUser: async (userId) => [...rows.values()].filter((r) => r.clerkUserId === userId),
    findByHash: async (hash) => [...rows.values()].find((r) => r.accountHash === hash),
    save: async (row) => {
      const old = rows.get(row.purchaseToken);
      if (old && (old.clerkUserId !== row.clerkUserId || old.updatedAt > row.updatedAt)) {
        return undefined;
      }
      const next = { replacedBy: null, ...old, ...row } as NonNullable<Row>;
      if (next.replacedBy) next.entitledUntil = null;
      rows.set(row.purchaseToken, next);
      return next;
    },
    retire: async (token, replacedBy) => {
      const old = rows.get(token);
      if (old) rows.set(token, { ...old, replacedBy, entitledUntil: null, updatedAt: new Date() });
    },
  };
  return { rows, store };
}

const acks = () => requests.filter((r) => r.url.endsWith(":acknowledge")).length;
const pro = (row: Row | null) => !!row?.entitledUntil && row.entitledUntil > new Date();
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof PlayError ? e.code : String(e))
  );

void (async () => {
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  check("no service account → not_configured", (await code(cancelSubscription("t"))) === "not_configured");
  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = JSON.stringify({
    client_email: "play@test.iam.gserviceaccount.com",
    private_key: privateKey,
  });

  // [fixture, Pro, acknowledges]
  const cases: [string, boolean, boolean][] = [
    ["active", true, true],
    ["grace", true, false],
    ["canceledFuture", true, true],
    ["canceledPast", false, false],
    ["hold", false, false],
    ["paused", false, false],
    ["pending", false, false],
    ["revoked", false, false],
  ];
  for (const [name, isPro, ack] of cases) {
    const { store } = memoryStore();
    purchases[name] = fixtures[name];
    const before = acks();
    const row = await syncPurchase(name, "user_a", store);
    check(
      `${name}: ${isPro ? "Pro" : "not Pro"}${ack ? ", acknowledged" : ""}`,
      pro(row) === isPro && acks() - before === (ack ? 1 : 0) && (!ack || row?.acknowledged === true)
    );
  }

  const [tokenRequest, getRequest, ackRequest] = requests;
  const form = new URLSearchParams(tokenRequest.body);
  const [header, claims, signature] = form.get("assertion")!.split(".");
  const decoded = JSON.parse(Buffer.from(claims, "base64url").toString());
  check(
    "JWT grant: RS256 signature and claims",
    form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" &&
      createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url") &&
      decoded.iss === "play@test.iam.gserviceaccount.com" &&
      decoded.scope === "https://www.googleapis.com/auth/androidpublisher" &&
      decoded.aud === "https://oauth2.googleapis.com/token" &&
      decoded.exp - decoded.iat === 3600
  );
  const api = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/it.chatlds.app/purchases";
  check(
    "get and acknowledge requests",
    getRequest.method === "GET" &&
      getRequest.url === `${api}/subscriptionsv2/tokens/active` &&
      getRequest.auth === "Bearer access" &&
      ackRequest.method === "POST" &&
      ackRequest.url === `${api}/subscriptions/chatlds_pro/tokens/active:acknowledge`
  );
  await cancelSubscription("a/b");
  const cancel = requests.at(-1)!;
  check(
    "cancel request, token encoded",
    cancel.url === `${api}/subscriptionsv2/tokens/a%2Fb:cancel` &&
      cancel.body === '{"cancellationContext":{"cancellationType":"DEVELOPER_REQUESTED_STOP_PAYMENTS"}}'
  );
  check("access token is cached", requests.filter((r) => r.url.includes("oauth2")).length === 1);

  // Upgrade: the new token inherits the old one's user and turns the old one off,
  // even if Google is later asked about the old token again.
  {
    const { rows, store } = memoryStore();
    purchases.old = fixtures.grace;
    purchases.new = fixtures.linked;
    await syncPurchase("old", "user_a", store);
    check(
      "linked token of another account → 409",
      (await code(syncPurchase("new", "user_b", store))) === "owned_by_other_account" && !rows.has("new")
    );
    const row = await syncPurchase("new", undefined, store);
    check("linked token: same user, annual plan", row?.clerkUserId === "user_a" && row.basePlanId === "annual" && pro(row));
    check("linked token: old row off", !pro(rows.get("old")));
    check("replaced token stays off after a resync", !pro(await syncPurchase("old", undefined, store)));
  }
  {
    const { rows, store } = memoryStore();
    purchases.old = fixtures.grace;
    purchases.new = { ...fixtures.pending, linkedPurchaseToken: "old" };
    await syncPurchase("old", "user_a", store);
    await syncPurchase("new", "user_a", store);
    check("pending plan change keeps the old subscription", pro(rows.get("old")) && !pro(rows.get("new")));
  }

  // Resubscribed from the Play Store: attributed through the expired token or
  // the expired account hash; unknown purchases are dropped, not acknowledged.
  for (const [label, expiredToken] of [
    ["expired token", "old"],
    ["expired account hash", "forgotten"],
  ]) {
    const { store } = memoryStore();
    purchases.old = fixtures.revoked;
    purchases.new = {
      ...fixtures.outOfApp,
      outOfAppPurchaseContext: { ...fixtures.outOfApp.outOfAppPurchaseContext, expiredPurchaseToken: expiredToken },
    };
    await syncPurchase("old", "user_a", store);
    const before = acks();
    const row = await syncPurchase("new", undefined, store);
    check(`out-of-app resubscribe via ${label}`, row?.clerkUserId === "user_a" && pro(row) && acks() === before + 1);
  }
  {
    const { rows, store } = memoryStore();
    purchases.new = fixtures.outOfApp;
    const before = acks();
    const { result: unattributed, logged } = await captureConsole(() => syncPurchase("new", undefined, store));
    check(
      "unattributable purchase: null, nothing stored or acknowledged",
      unattributed === null && rows.size === 0 && acks() === before
    );
    check(
      "unattributable purchase is logged",
      logged.length === 1 && logged[0].startsWith("Play purchase not attributed to a user")
    );
  }

  // One purchase, two accounts.
  {
    const { rows, store } = memoryStore();
    purchases.active = fixtures.active; // carries user_a's account hash
    purchases.grace = fixtures.grace; // carries none
    const before = acks();
    check(
      "account hash of another user → 409, not stored or acknowledged",
      (await code(syncPurchase("active", "user_b", store))) === "owned_by_other_account" &&
        rows.size === 0 &&
        acks() === before
    );
    await syncPurchase("grace", "user_a", store);
    check(
      "no account hash: first claim wins",
      (await code(syncPurchase("grace", "user_b", store))) === "owned_by_other_account" &&
        rows.get("grace")?.clerkUserId === "user_a"
    );
  }

  purchases.other = fixtures.otherProduct;
  check("unknown product", (await code(syncPurchase("other", "user_a", memoryStore().store))) === "unknown_product");
  // "missing" is answered with a 410.
  check(
    "token Google rejects → unknown_product",
    (await code(syncPurchase("missing", "user_a", memoryStore().store))) === "unknown_product"
  );

  getReply = () => new Response("applicationNotFound", { status: 404 });
  check(
    "a 404 (setup) is `google`, so it is retried",
    (await code(syncPurchase("t", "user_a", memoryStore().store))) === "google"
  );
  getReply = undefined;

  // A resubscription from the Play Store: the acknowledge stamps the account hash,
  // and another account can't claim it while the previous holder is known.
  {
    const { rows, store } = memoryStore();
    purchases.old = fixtures.revoked;
    purchases.new = {
      ...fixtures.outOfApp,
      outOfAppPurchaseContext: {
        ...fixtures.outOfApp.outOfAppPurchaseContext,
        expiredPurchaseToken: "forgotten",
      },
    };
    await syncPurchase("old", "user_a", store);
    check(
      "expired account hash of a known user → 409 for another",
      (await code(syncPurchase("new", "user_b", store))) === "owned_by_other_account" && !rows.has("new")
    );
    await syncPurchase("new", "user_a", store);
    check(
      "resubscription acknowledge carries the account hash",
      requests.findLast((r) => r.url.endsWith(":acknowledge"))?.body ===
        JSON.stringify({ externalAccountIds: { obfuscatedAccountId: accountHash("user_a") } })
    );
    const before = acks();
    ackReply = () =>
      requests.at(-1)!.body === "{}" ? new Response(null) : new Response("no stamp", { status: 400 });
    const unstamped = await syncPurchase("new", "user_a", store);
    check(
      "refused stamp: acknowledged again without it",
      unstamped?.acknowledged === true && acks() === before + 2
    );
    ackReply = () => new Response(null);
  }

  // Two overlapping syncs: the one fetched first must not win by writing last.
  {
    const { rows, store } = memoryStore();
    purchases.t = fixtures.active;
    await syncPurchase("t", "user_a", store);
    const later = new Date(Date.now() + 60_000);
    rows.set("t", { ...rows.get("t")!, state: "SUBSCRIPTION_STATE_EXPIRED", entitledUntil: null, updatedAt: later });
    check("older snapshot is dropped", !pro(await syncPurchase("t", "user_a", store)));
  }

  // Acknowledge: a racing sync may get there first; a server error is retried.
  {
    const { rows, store } = memoryStore();
    purchases.t = fixtures.active;
    ackReply = () => {
      purchases.t = { ...fixtures.active, acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" };
      return new Response("already", { status: 400 });
    };
    check("already acknowledged is success", (await syncPurchase("t", "user_a", store))?.acknowledged === true);
    purchases.t = fixtures.active;
    ackReply = () => new Response("secret detail", { status: 500 });
    const error = await syncPurchase("t", "user_a", store).catch((e: PlayError) => e);
    check(
      "failed acknowledge: row kept, error without Google's body",
      error instanceof PlayError && error.message === "Google 500" && pro(rows.get("t"))
    );
    ackReply = () => new Response(null);
  }

  // Silent grace (ACTIVE past expiry) and the refetch of lapsed periods.
  {
    const row = (agoMs: number, state: string, autoRenewing = true) =>
      ({ state, autoRenewing, entitledUntil: new Date(Date.now() - agoMs) }) as NonNullable<Row>;
    const hour = 3_600_000;
    check(
      "silent grace: 24h, only ACTIVE and renewing",
      isEntitled(row(hour, "SUBSCRIPTION_STATE_ACTIVE")) &&
        !isEntitled(row(25 * hour, "SUBSCRIPTION_STATE_ACTIVE")) &&
        !isEntitled(row(hour, "SUBSCRIPTION_STATE_ACTIVE", false)) &&
        !isEntitled(row(hour, "SUBSCRIPTION_STATE_CANCELED"))
    );

    const { rows, store } = memoryStore();
    purchases.t = fixtures.active;
    await syncPurchase("t", "user_a", store);
    const lapse = (days: number) =>
      rows.set("t", { ...rows.get("t")!, entitledUntil: new Date(Date.now() - days * 24 * hour), updatedAt: new Date(0) });
    lapse(8);
    check("lapsed over 7 days ago: not refetched", !isEntitled((await refreshedPlayRows("user_a", store))[0]));
    lapse(2);
    check("lapsed renewal is refetched", isEntitled((await refreshedPlayRows("user_a", store))[0]));
    lapse(2);
    const answer = globalThis.fetch;
    let late: Promise<Response> | undefined;
    globalThis.fetch = () =>
      (late = new Promise<Response>((done) => setTimeout(() => done(new Response("late", { status: 500 })), 4_000)));
    const start = Date.now();
    let waited = 0;
    const { result: [stale], logged } = await captureConsole(async () => {
      const refreshed = await refreshedPlayRows("user_a", store);
      waited = Date.now() - start;
      globalThis.fetch = answer;
      // The refresh keeps going in the background and logs the late 500.
      await late;
      await new Promise((settled) => setTimeout(settled, 50));
      return refreshed;
    });
    check("slow Google: stored row after about 3s", !isEntitled(stale) && waited >= 2900 && waited < 3900);
    check("slow Google: the late failure is logged", logged.length === 1 && logged[0].startsWith("[play] refresh failed"));
  }

  // Entitlements: Pro from either table, website (Stripe) or Google Play.
  {
    const { store } = memoryStore();
    purchases.t = fixtures.active;
    await syncPurchase("t", "user_a", store);
    const DAY = 24 * 60 * 60 * 1000;
    const web = (status: string, endsInDays: number, cancelAtPeriodEnd = false) => async () => [
      {
        subscriptionId: "sub_1",
        clerkUserId: "user_a",
        customerId: "cus_1",
        status,
        currentPeriodEnd: new Date(Date.now() + endsInDays * DAY),
        cancelAtPeriodEnd,
        updatedAt: new Date(),
      },
    ];
    const noWeb = async () => [];
    const down = () => Promise.reject(new Error("database down"));
    const noPlay = { ...store, findByUser: noWeb };

    const play = await getSessionEntitlements("user_a", store, noWeb);
    const none = await getSessionEntitlements("user_b", store, noWeb);
    check(
      "session entitlements: Play",
      play.isPro && play.source === "play" && play.limits.chatRequests === 300 && !none.isPro
    );
    const source = async (status: string, days: number, cancelled = false) =>
      (await getSessionEntitlements("user_a", noPlay, web(status, days, cancelled))).source;
    check(
      "session entitlements: website subscription by status and period",
      (await source("active", 20)) === "web" &&
        (await source("past_due", 20)) === "web" &&
        (await source("active", -2)) === "web" && // renewal webhook late
        (await source("active", -4)) === null &&
        (await source("active", 20, true)) === "web" &&
        (await source("active", -2, true)) === null && // cancelled: no late renewal to wait for
        (await source("canceled", 20)) === null &&
        (await source("incomplete", 20)) === null &&
        (await source("unpaid", 20)) === null
    );
    const { result: free, logged } = await captureConsole(() =>
      getSessionEntitlements("user_a", { ...store, findByUser: down }, down)
    );
    check(
      "a failed lookup reads as free and is logged",
      !free.isPro && logged.length === 2 && logged.some((line) => line.startsWith("[play] entitlement failed"))
    );

    const full = await getBillingEntitlements("user_a", store, noWeb);
    const both = await getBillingEntitlements("user_a", store, web("active", 20));
    const { result: lookups } = await captureConsole(async () => [
      await getBillingEntitlements("user_c", { ...store, findByUser: down }, noWeb),
      await getBillingEntitlements("user_c", store, down),
    ]);
    check(
      "a failed lookup offers no web checkout; a successful one with no rows does",
      lookups.every((e) => !offersWebCheckout(e)) &&
        !full.lookupFailed && offersWebCheckout({ source: null, play: null })
    );
    check(
      "billing entitlements: source, play and web details",
      full.plan === "pro" && full.source === "play" && full.play?.basePlanId === "monthly" &&
        full.play.autoRenewing && typeof full.play.expiresAt === "number" &&
        both.source === "both" && both.subscription.id === "sub_1" && both.subscription.autoRenewing
    );

    process.env.DATABASE_URL = "postgresql://u:p@localhost/db"; // never reached: fetch is stubbed
    const key = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
    const { result: overviews } = await captureConsole(async () => {
      const configured = await getBillingOverview("user_a");
      delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
      return { configured, unconfigured: await getBillingOverview("user_a") };
    });
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = key;
    check(
      "`source` is sent only when Play is configured",
      "source" in overviews.configured && overviews.configured.billingConfigured &&
        !("source" in overviews.unconfigured) && !overviews.unconfigured.billingConfigured
    );
  }

  // The public notification route: only the shared secret opens it.
  {
    const post = async (secret: string | null, notification?: object) => {
      const data = notification && Buffer.from(JSON.stringify(notification)).toString("base64");
      const url = `https://chatlds.it/api/billing/play/rtdn${secret === null ? "" : `?secret=${secret}`}`;
      const body = JSON.stringify({ message: { data } });
      return (await rtdn(new Request(url, { method: "POST", body }))).status;
    };
    const sub = { packageName: "it.chatlds.app", subscriptionNotification: { purchaseToken: "t" } };
    const before = requests.length;
    delete process.env.PLAY_RTDN_SECRET;
    const unset = [await post("", sub), await post(null, sub)];
    process.env.PLAY_RTDN_SECRET = "s3cret";
    const wrong = [await post(null, sub), await post("", sub), await post("s3cre", sub), await post("S3CRET", sub)];
    check(
      "rtdn rejects a missing, wrong or unconfigured secret before any work",
      [...unset, ...wrong].every((status) => status === 401) && requests.length === before
    );
    check(
      "rtdn acknowledges test, foreign-package and one-time notifications unprocessed",
      (await post("s3cret", { packageName: "it.chatlds.app", testNotification: {} })) === 204 &&
        (await post("s3cret", { ...sub, packageName: "other" })) === 204 &&
        (await post("s3cret", { packageName: "it.chatlds.app", voidedPurchaseNotification: { purchaseToken: "t", productType: 2 } })) === 204 &&
        (await post("s3cret")) === 204 &&
        requests.length === before
    );
    // A rejected token is dropped; a Google or database failure is redelivered
    // (the route's real store reaches no database here).
    purchases.t = fixtures.active;
    process.env.DATABASE_URL = "postgresql://u:p@localhost/db";
    const { result: statuses, logged } = await captureConsole(async () => [
      await post("s3cret", { ...sub, subscriptionNotification: { purchaseToken: "missing" } }),
      await post("s3cret", sub),
    ]);
    check("rtdn: 204 for a rejected token, 500 when processing fails", statuses[0] === 204 && statuses[1] === 500);
    check("rtdn: both failures are logged", logged.length === 2 && logged.every((line) => line.startsWith("[play] rtdn failed")));
  }

  // Verify is rate limited per user before it spends any Google quota. The user
  // and the limiter are replaced in the module cache; the route is loaded after that.
  {
    const stub = (id: string, exports: object) => {
      const path = require.resolve(id);
      require.cache[path] = { id: path, filename: path, loaded: true, exports } as NodeJS.Module;
    };
    let allowed = true;
    const limited: unknown[][] = [];
    stub("@/lib/auth/user", { getUserId: async () => "user_a" });
    stub("@/lib/rag/cache", {
      getSlidingWindowRateLimit: (...config: unknown[]) => ({
        limit: async (key: string) => {
          limited.push([...config, key]);
          return { success: allowed, reset: Date.now() + 60_000 };
        },
      }),
    });
    delete require.cache[require.resolve("@/lib/billing/limits")]; // loaded above with the real one
    const { POST: verify } = await import("@/app/api/billing/play/verify/route");
    const post = () =>
      verify(new Request("https://chatlds.it", { method: "POST", body: '{"purchaseToken":"missing"}' }));
    const log = console.error;
    console.error = () => {};
    const passed = await post();
    console.error = log;
    allowed = false;
    const before = requests.length;
    const refused = await post();
    const body = await refused.json();
    check(
      "verify: 120 per hour per user, 429 without calling Google",
      passed.status === 400 &&
        refused.status === 429 &&
        body.error === "rate_limited" &&
        typeof body.reset === "number" &&
        Number(refused.headers.get("retry-after")) > 0 &&
        requests.length === before &&
        String(limited[0]) === "play-verify,120,1 h,user_a"
    );
  }

  // A 401 drops the cached access token; a refused key is not a refused purchase.
  {
    const tokens = () => requests.filter((r) => r.url.includes("oauth2")).length;
    const before = tokens();
    getReply = () => new Response("no", { status: 401 });
    await code(syncPurchase("t", "user_a", memoryStore().store));
    getReply = undefined;
    tokenReply = () => new Response("invalid_grant", { status: 400 });
    const refused = await code(syncPurchase("t", "user_a", memoryStore().store));
    check("401 refreshes the token; OAuth failure is `google`", refused === "google" && tokens() === before + 1);
    tokenReply = undefined;
  }

  // The billing page's status line: the same state reads differently without access.
  const status = (source: "play" | "web" | null, state: string, autoRenewing = true) =>
    playStatus(source, {
      productId: "chatlds_pro",
      basePlanId: null,
      state: `SUBSCRIPTION_STATE_${state}`,
      expiresAt: null,
      autoRenewing,
    });
  check(
    "billing page status: renews, ends, grace, and states without access",
    status("play", "ACTIVE") === "renews" &&
      status("play", "CANCELED", false) === "ends" &&
      status("play", "IN_GRACE_PERIOD") === "grace" &&
      status(null, "ON_HOLD") === "onHold" &&
      status("web", "PAUSED") === "paused" &&
      status(null, "PENDING", false) === "pending" &&
      status(null, "ACTIVE") === "inactive"
  );

  const checkout = (state: string | null, source: "web" | null = null) =>
    offersWebCheckout({
      source,
      play: state
        ? {
            productId: "chatlds_pro",
            basePlanId: null,
            state: `SUBSCRIPTION_STATE_${state}`,
            expiresAt: null,
            autoRenewing: false,
          }
        : null,
    });
  check(
    "no web checkout while Play is on hold, paused or pending",
    !checkout("ON_HOLD") &&
      !checkout("PAUSED") &&
      !checkout("PENDING") &&
      checkout(null) &&
      checkout("PAUSED", "web")
  );

  // The two guarantees the real store enforces in SQL.
  let upsert = "";
  const client = neon("postgresql://u:p@localhost/db");
  const db = drizzle({ client, schema, logger: { logQuery: (q) => void (upsert = q) } });
  await playStore(db)
    .save({
      purchaseToken: "t",
      clerkUserId: "user_a",
      accountHash: "h",
      productId: "chatlds_pro",
      state: "s",
      updatedAt: new Date(),
    })
    .catch(() => {}); // the stubbed fetch is not a database
  check(
    "upsert keeps replaced tokens off, never changes owner, drops older snapshots",
    upsert.includes(
      '"entitled_until" = case when "rag_play_subscriptions"."replaced_by" is null then excluded.entitled_until end'
    ) &&
      /do update set .* where \("rag_play_subscriptions"\."clerk_user_id" = \$\d+ and "rag_play_subscriptions"\."updated_at" <= \$\d+\) returning/.test(
        upsert
      )
  );

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
