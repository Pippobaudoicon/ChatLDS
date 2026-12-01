/**
 * Account deletion: paid billing (Google Play and Clerk) is cancelled, then every user-keyed table is
 * wiped in one batch, then Clerk. The route's 401 is not covered here (Clerk
 * auth() needs a request context; the repo has no route-handler test pattern),
 * so this tests the extracted deleteAccount() with a real (unconnected)
 * drizzle instance for SQL generation and a stubbed Clerk client.
 *
 * Run: `pnpm run test:delete-account`
 */
import { generateKeyPairSync } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { deleteAccount } from "@/lib/auth/delete-account";
import * as schema from "@/lib/db/schema";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

const tables = [
  "rag_play_subscriptions",
  "rag_message_feedback",
  "rag_user_memory_periods",
  "rag_conversation_memories",
  "rag_user_memory_profiles",
  "rag_user_settings",
  "rag_conversations",
];

type Item = { id: string; status: string; plan: { isDefault: boolean } | null };

// Google Play cancel: a stubbed fetch records the calls. `token` fails with
// `playError`; asked again, Google says it still renews unless `ended`.
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = JSON.stringify({
  client_email: "play@test.iam.gserviceaccount.com",
  private_key: privateKey,
});

type PlayRow = { purchaseToken: string; state: string; autoRenewing: boolean; replacedBy: string | null };
const playRow = (purchaseToken: string, state = "ACTIVE", autoRenewing = true): PlayRow => ({
  purchaseToken,
  state: `SUBSCRIPTION_STATE_${state}`,
  autoRenewing,
  replacedBy: null,
});

async function run(opts: {
  items?: Item[];
  billingError?: number;
  deleteError?: number;
  play?: PlayRow[];
  playError?: number;
  ended?: boolean;
}) {
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("oauth2")) return Response.json({ access_token: "access" });
    const token = url.split("/tokens/")[1];
    if (token.endsWith(":cancel")) {
      calls.push(`play:${token}`);
      return opts.playError
        ? new Response("no", { status: opts.playError })
        : Response.json({});
    }
    return Response.json({
      subscriptionState: opts.ended ? "SUBSCRIPTION_STATE_EXPIRED" : "SUBSCRIPTION_STATE_ACTIVE",
      lineItems: [{ productId: "chatlds_pro", autoRenewingPlan: { autoRenewEnabled: !opts.ended } }],
    });
  };
  let statements: { sql: string; params: unknown[] }[] = [];
  const real = drizzle({ client: neon("postgresql://u:p@localhost/db"), schema });
  const db = {
    // The one read: the user's Play subscriptions.
    select: () => ({ from: () => ({ where: async () => opts.play ?? [] }) }),
    delete: real.delete.bind(real),
    batch: async (qs: { toSQL: () => { sql: string; params: unknown[] } }[]) => {
      calls.push("batch");
      statements = qs.map((q) => q.toSQL());
    },
  } as unknown as Parameters<typeof deleteAccount>[1];
  const clerk = (async () => ({
    billing: {
      getUserBillingSubscription: async () => {
        if (opts.billingError) throw Object.assign(new Error("billing"), { status: opts.billingError });
        return { subscriptionItems: opts.items ?? [] };
      },
      cancelSubscriptionItem: async (id: string, p: { endNow: boolean }) => {
        calls.push(`cancel:${id}:${p.endNow}`);
      },
    },
    users: {
      deleteUser: async (id: string) => {
        calls.push(`delete:${id}`);
        if (opts.deleteError) throw Object.assign(new Error("clerk"), { status: opts.deleteError });
      },
    },
  })) as unknown as Parameters<typeof deleteAccount>[2];
  const error = await deleteAccount("user_1", db, clerk).then(
    () => null,
    (e: unknown) => e
  );
  return { calls, statements, error };
}

void (async () => {
  const items: Item[] = [
    { id: "free", status: "active", plan: { isDefault: true } },
    { id: "pro", status: "active", plan: { isDefault: false } },
    { id: "next", status: "upcoming", plan: { isDefault: false } },
    { id: "old", status: "ended", plan: { isDefault: false } },
    { id: "noplan", status: "active", plan: null },
  ];
  const r = await run({ items });
  check(
    "every statement deletes only the user's rows",
    r.statements.length === tables.length &&
      tables.every(
        (t, i) =>
          r.statements[i].sql ===
            `delete from "${t}" where "${t}"."clerk_user_id" = $1` &&
          r.statements[i].params[0] === "user_1" &&
          r.statements[i].params.length === 1
      )
  );
  check(
    "cancels only active/upcoming non-default items, then batch, then Clerk delete",
    r.calls.join(",") === "cancel:pro:true,cancel:next:true,batch,delete:user_1"
  );

  for (const status of [404, 403]) {
    const t = await run({ billingError: status });
    check(`billing ${status} is tolerated`, t.error === null && t.calls.join(",") === "batch,delete:user_1");
  }
  const b = await run({ billingError: 500 });
  check("other billing errors abort before any delete", b.error !== null && b.calls.length === 0);

  const gone = await run({ deleteError: 404 });
  check("Clerk 404 (retry) is success after the batch", gone.error === null && gone.calls.join(",") === "batch,delete:user_1");
  const fail = await run({ deleteError: 500 });
  check("other Clerk errors propagate", fail.error !== null);

  const play = [
    playRow("renewing"),
    playRow("hold", "ON_HOLD"),
    playRow("cancelled", "CANCELED", false),
    playRow("expired", "EXPIRED"),
    playRow("pending", "PENDING"),
    { ...playRow("replaced"), replacedBy: "renewing" },
  ];
  const p = await run({ items, play });
  check(
    "cancels the renewable Play subscriptions first, then the rest",
    p.error === null &&
      p.calls.join(",") ===
        "play:renewing:cancel,play:hold:cancel,cancel:pro:true,cancel:next:true,batch,delete:user_1"
  );
  const down = await run({ items, play: [playRow("renewing")], playError: 500 });
  check(
    "a Play cancel failure aborts before anything is cancelled or deleted",
    down.error !== null && down.calls.join(",") === "play:renewing:cancel"
  );
  for (const [label, opts] of [
    ["410 (long gone)", { playError: 410 }],
    ["refused but already ended", { playError: 400, ended: true }],
  ] as const) {
    const t = await run({ play: [playRow("renewing")], ...opts });
    check(`Play ${label} is tolerated`, t.error === null && t.calls.includes("delete:user_1"));
  }

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
