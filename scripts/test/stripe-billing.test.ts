/**
 * Stripe subscriptions: what syncSubscription stores, and the webhook's signature
 * check. Stripe is a fake client; the database is a real drizzle instance that only
 * records its SQL, as in play-billing.test.ts.
 *
 * Run: `pnpm run test:stripe-billing`
 */
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import Stripe from "stripe";
import { POST as webhook } from "@/app/api/billing/stripe/webhook/route";
import { syncSubscription } from "@/lib/billing/stripe";
import * as schema from "@/lib/db/schema";
import { captureConsole } from "./capture-console";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

const queries: { sql: string; params: unknown[] }[] = [];
const db = drizzle({
  client: neon("postgresql://u:p@localhost/db"),
  schema,
  logger: { logQuery: (sql, params) => void queries.push({ sql, params }) },
});
globalThis.fetch = async () => {
  throw new Error("no network in this test");
};

/** Syncs one subscription and returns the statement it ran, if any. */
async function sync(over: object) {
  queries.length = 0;
  const subscription = {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    metadata: { userId: "user_1" },
    cancel_at_period_end: false,
    cancel_at: null,
    items: { data: [{ current_period_end: 1_800_000_000 }] },
    ...over,
  };
  const stripe = { subscriptions: { retrieve: async () => subscription } } as unknown as Stripe;
  // The stubbed fetch is not a database.
  await captureConsole(() => syncSubscription("sub_1", stripe, db).catch(() => {}));
  return queries[0];
}

void (async () => {
  const live = await sync({});
  check(
    "a live subscription is upserted for the user in its metadata",
    live.sql.startsWith('insert into "rag_stripe_subscriptions"') &&
      live.sql.includes('on conflict ("subscription_id") do update') &&
      live.params.slice(0, 6).join() ===
        `sub_1,user_1,cus_1,active,${new Date(1_800_000_000_000).toISOString()},false`
  );
  check(
    "an older answer never overwrites a newer one",
    /where "rag_stripe_subscriptions"\."updated_at" <= \$\d+$/.test(live.sql)
  );
  check(
    "a cancellation is stored, by period end or by date",
    (await sync({ cancel_at_period_end: true })).params[5] === true &&
      (await sync({ cancel_at: 1_800_000_000 })).params[5] === true
  );
  const ended = [await sync({ status: "canceled" }), await sync({ status: "incomplete_expired" })];
  check(
    "an ended subscription only updates its row, never creates one",
    ended.every((q) => q.sql.startsWith('update "rag_stripe_subscriptions"'))
  );
  check("a subscription that isn't ours is ignored", (await sync({ metadata: {} })) === undefined);

  const body = JSON.stringify({ id: "evt_1", object: "event", type: "invoice.paid", data: { object: {} } });
  const signature = new Stripe("sk_test_x").webhooks.generateTestHeaderString({
    payload: body,
    secret: "whsec_test",
  });
  const post = async (header: string | null, payload = body) =>
    (
      await webhook(
        new Request("https://chatlds.it/api/billing/stripe/webhook", {
          method: "POST",
          body: payload,
          headers: header === null ? {} : { "stripe-signature": header },
        })
      )
    ).status;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
  const unset = await post(signature);
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  check(
    "webhook: only Stripe's signature on the exact body opens it",
    unset === 503 &&
      (await post(signature)) === 204 &&
      (await post(signature, body.replace("evt_1", "evt_2"))) === 400 &&
      (await post("t=1,v1=00")) === 400 &&
      (await post(null)) === 400
  );

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
