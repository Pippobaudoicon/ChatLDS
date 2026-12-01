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
import {
  accountHash,
  cancelSubscription,
  playStore,
  PlayError,
  syncPurchase,
  type PlayPurchase,
} from "@/lib/billing/play";
import * as schema from "@/lib/db/schema";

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

// Fake Google: purchases by token; records every request.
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
    return Response.json({ access_token: "access", expires_in: 3600 });
  }
  if (url.endsWith(":acknowledge")) return new Response(null);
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
    findByHash: async (hash) => [...rows.values()].find((r) => r.accountHash === hash),
    save: async (row) => {
      const old = rows.get(row.purchaseToken);
      if (old && old.clerkUserId !== row.clerkUserId) return undefined;
      const next = { replacedBy: null, updatedAt: new Date(), ...old, ...row } as NonNullable<Row>;
      if (next.replacedBy) next.entitledUntil = null;
      rows.set(row.purchaseToken, next);
      return next;
    },
    retire: async (token, replacedBy) => {
      const old = rows.get(token);
      if (old) rows.set(token, { ...old, replacedBy, entitledUntil: null });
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
    check(
      "unattributable purchase: null, nothing stored or acknowledged",
      (await syncPurchase("new", undefined, store)) === null && rows.size === 0 && acks() === before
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
  check("Google error", (await code(syncPurchase("missing", "user_a", memoryStore().store))) === "google");

  // The two guarantees the real store enforces in SQL.
  let upsert = "";
  const client = neon("postgresql://u:p@localhost/db");
  const db = drizzle({ client, schema, logger: { logQuery: (q) => void (upsert = q) } });
  await playStore(db)
    .save({ purchaseToken: "t", clerkUserId: "user_a", accountHash: "h", productId: "chatlds_pro", state: "s" })
    .catch(() => {}); // the stubbed fetch is not a database
  check(
    "upsert keeps replaced tokens off and never changes owner",
    upsert.includes(
      '"entitled_until" = case when "rag_play_subscriptions"."replaced_by" is null then excluded.entitled_until end'
    ) && /do update set .* where "rag_play_subscriptions"\."clerk_user_id" = \$\d+ returning/.test(upsert)
  );

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
