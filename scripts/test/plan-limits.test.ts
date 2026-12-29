/**
 * The plans' numbers, from the table the admin app changes to what chat and search enforce, and
 * the reset of one user's usage. Better Auth runs for real; Neon and Upstash are in memory, behind fetch.
 *
 * Run: `pnpm run test:plan-limits`
 */
import { readFileSync } from "node:fs";
import { memoryAdapter } from "better-auth/adapters/memory";
import { adminService } from "@/lib/auth/admin-service";
import type { AuthEvent } from "@/lib/auth/events";
import { createAuth, startSession } from "@/lib/auth/server";
import { getSessionEntitlements } from "@/lib/billing/entitlements";
import { getBillingUsageSummary, planKey, planLimiter, userLimits } from "@/lib/billing/limits";
import { planLimits, planLimitsInput } from "@/lib/billing/plan-limits";
import { getChatRateLimiter } from "@/lib/chat/rate-limit";
import { CLIENT_IP_HEADER } from "@/lib/auth/client-ip";
import { cookieOf } from "./browser-cookies";
import { captureConsole } from "./capture-console";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
process.env.DATABASE_URL = "postgresql://u:p@db.test/db";
process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "t";
process.env.ADMIN_SERVICE_TOKEN = "service-token";
// Set on Vercel, where the tests run before every build.
for (const name of ["UPSTASH_KV_REST_API_URL", "SUBSCRIPTION_FREE_MAX_TOP_K", "SUBSCRIPTION_PRO_MAX_TOP_K"]) delete process.env[name];

// ---------- the table ----------
const COLUMNS = ["plan", "chat_requests", "search_requests", "max_sources"];
const rows = new Map<string, Record<string, unknown>>();
let database: "ok" | "fails" | "never" = "ok";
let reads = 0;
function sql({ query, params }: { query: string; params: unknown[] }) {
  if (!query.includes('"plan_limits"')) throw new Error(`not this table: ${query}`);
  if (query.startsWith("insert")) {
    const [insert, update] = query.split("do update set");
    const columns = [...insert.split("values")[0].matchAll(/"(\w+)"/g)].map((m) => m[1]).slice(1);
    const old = rows.get(String(params[0]));
    const set = [...update.matchAll(/"(\w+)" = \$(\d+)/g)].map(([, column, n]) => [column, params[Number(n) - 1]]);
    rows.set(String(params[0]), old ? { ...old, ...Object.fromEntries(set) } : Object.fromEntries(columns.map((column, i) => [column, params[i]])));
  } else reads += 1;
  const found = query.startsWith("select") ? [...rows.values()] : [];
  return Response.json({
    command: query.split(" ")[0].toUpperCase(),
    rowCount: found.length,
    fields: COLUMNS.map((name) => ({ name, dataTypeID: name === "plan" ? 25 : 23 })),
    rows: found.map((row) => COLUMNS.map((name) => (row[name] == null ? null : String(row[name])))),
  });
}

// ---------- the counters: what Upstash's sliding-window scripts do, within one window ----------
const counters = new Map<string, number>();
function redis([name, hash, , key, , , limit]: string[]) {
  if (name === "incrby") {
    counters.set(hash, (counters.get(hash) ?? 0) - 1); // only ever used to give one back
    return { result: counters.get(hash) };
  }
  if (name === "del") return { result: Number(counters.delete(hash)) };
  if (name.toLowerCase() !== "evalsha") return { result: 1 };
  const used = counters.get(key) ?? 0;
  if (hash.startsWith("ee3a3265")) return { result: [Number(limit) - used, Number(limit)] }; // getRemaining
  if (hash.startsWith("977fb636")) {
    if (used >= Number(limit)) return { result: [-1, Number(limit)] };
    counters.set(key, used + 1);
    return { result: [Number(limit) - used - 1, Number(limit)] };
  }
  for (const found of counters.keys()) if (found.startsWith(key.replace(/\*$/, ""))) counters.delete(found); // reset
  return { result: null };
}
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(String(init?.body));
  if (!String(url).endsWith("/sql")) return Response.json(Array.isArray(body[0]) ? body.map(redis) : redis(body));
  if (database === "never") return new Promise(() => {});
  if (database === "fails") return Response.json({ message: 'relation "plan_limits" does not exist', code: "42P01" }, { status: 400 });
  return sql(body);
};

let now = Date.now();
Date.now = () => now;
const aMinuteLater = () => {
  now += 60_000;
  return planLimits();
};
const noPlay = { findByUser: async () => [] } as never;
const web = [{ status: "active", currentPeriodEnd: new Date(now + 864e5), subscriptionId: "s", cancelAtPeriodEnd: false }];
const plan = (id: string, pro = false) => getSessionEntitlements(id, noPlay, async () => (pro ? web : []) as never);

void (async () => {
  // Without a row or a database: the numbers in the code.
  const inCode = {
    guest: { chatRequests: 5, searchRequests: 60, maxSources: 10 },
    free: { chatRequests: 40, searchRequests: 60, maxSources: 10 },
    pro: { chatRequests: 200, searchRequests: 300, maxSources: 30 },
  };
  database = "fails"; // as before the migration
  const { result: without, logged } = await captureConsole(planLimits);
  check("no table: the numbers in the code, and one line in the log", same(without, inCode) && logged.length === 1);
  database = "never";
  check("a database that does not answer: the same, without waiting for it", same(await aMinuteLater(), inCode));
  database = "ok";
  check("no rows: the same", same(await aMinuteLater(), inCode));
  const seed = readFileSync("migrations/0025_plan_limits.sql", "utf8");
  for (const [, name, chat, search, sources] of seed.matchAll(/\('(\w+)', (\d+), (\d+), (\w+)\)/g)) {
    rows.set(name, { plan: name, chat_requests: chat, search_requests: search, max_sources: sources === "NULL" ? null : sources });
  }
  check("the migration starts from the same numbers", rows.size === 3 && same(await aMinuteLater(), inCode));

  // Validation.
  const accepts = (input: object) => planLimitsInput.safeParse({ plan: "free", ...input }).success;
  check(
    "whole numbers within the limits, for a known plan, and something to change",
    accepts({ chatRequests: 1 }) &&
      accepts({ chatRequests: 5000, searchRequests: 5000, maxSources: 50 }) &&
      accepts({ plan: "guest", chatRequests: 3 }) &&
      ![
        {},
        { chatRequests: 0 },
        { chatRequests: -1 },
        { chatRequests: 5001 },
        { searchRequests: 2.5 },
        { searchRequests: "60" },
        { searchRequests: null },
        { maxSources: 0 },
        { maxSources: 51 },
        { plan: "gold", chatRequests: 1 },
        { plan: "guest", maxSources: 5 },
        { chatRequest: 5 },
      ].some(accepts)
  );

  // Who may change them.
  const db: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [], twoFactor: [] };
  for (const id of ["boss", "anna", "bob"]) {
    const dates = { createdAt: new Date(), updatedAt: new Date() };
    db.user.push({ id, name: id, email: `${id}@example.com`, emailVerified: true, role: id === "boss" ? "admin" : "user", twoFactorEnabled: true, ...dates });
  }
  const events: AuthEvent[] = [];
  const save = async (event: AuthEvent) => void events.push(event);
  const auth = createAuth(memoryAdapter(db), async () => {}, save, "https://admin.chatlds.it", async () => {});
  const last = () => events.at(-1)!;
  const cookie = async (id: string) => cookieOf(await startSession(id, new Headers(), auth));
  const call = async (as: string, path: string, body?: object) => {
    const res = await auth.handler(
      new Request(`https://chatlds.it/api/auth/admin/${path}`, {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
        headers: { host: "chatlds.it", origin: "https://admin.chatlds.it", "content-type": "application/json", cookie: as },
      })
    );
    return { status: res.status, json: JSON.parse((await res.text()) || "null") };
  };
  const service = async (path: string, body?: object, token = "service-token") => {
    const res = await adminService(
      new Request(`https://chatlds.it/api/admin-service/${path}`, {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, "x-admin-on-behalf-of": "Claude Code" },
      }),
      path,
      auth,
      save
    );
    return { status: res.status, json: await res.json() };
  };
  const anna = await cookie("anna");
  const noCode = await cookie("boss");
  const boss = await cookie("boss");
  db.session.at(-1)!.twoFactorAt = new Date(now);
  counters.clear();
  const annaChat = async (limits: Awaited<ReturnType<typeof plan>>) => planLimiter("chat", limits)!.limit(planKey("chat", limits, "anna"));
  await annaChat(await plan("anna"));
  const state = () => JSON.stringify([[...rows], [...counters].filter(([key]) => key.includes(":monthly:"))]);
  const before = state();
  const tries: [string, object?][] = [
    ["plan-limits"],
    ["save-plan-limits", { plan: "free", chatRequests: 1000 }],
    ["reset-usage", { userId: "anna", kind: "both" }],
  ];
  const refusals = async (as: string) => (await Promise.all(tries.map(([path, body]) => call(as, path, body)))).map((r) => r.json.code).join();
  check("not an admin: refused", (await refusals(anna)) === "ADMIN_ONLY,ADMIN_ONLY,ADMIN_ONLY");
  check("an admin who gave no code: refused", (await refusals(noCode)) === "TWO_FACTOR_REQUIRED,TWO_FACTOR_REQUIRED,TWO_FACTOR_REQUIRED");
  check("nobody signed in: refused", (await refusals("")) === "UNAUTHORIZED,UNAUTHORIZED,UNAUTHORIZED");
  const badToken = await Promise.all(tries.map(([path, body]) => service(path, body, "nope")));
  check("the service with a wrong token: refused", badToken.every((r) => r.status === 401));
  check("and nothing changed", before === state());

  // A change.
  const read = await call(boss, "plan-limits");
  check("read: the numbers and what they may be", same(read.json.limits, inCode) && read.json.ranges.maxSources.max === 50);
  const saved = await call(boss, "save-plan-limits", { plan: "free", chatRequests: 50, maxSources: 12 });
  check(
    "saved, logged with who, whose plan, old and new",
    saved.status === 200 &&
      saved.json.before.chatRequests === 40 &&
      saved.json.after.chatRequests === 50 &&
      last().type === "admin-save-plan-limits" &&
      last().outcome === "ok" &&
      last().userId === "boss" &&
      last().path === "/admin/save-plan-limits?plan=free&chatRequests=40>50&maxSources=10>12"
  );
  const wrong = await call(boss, "save-plan-limits", { plan: "free", chatRequests: 0 });
  check("a wrong number: 400, logged as failed", wrong.status === 400 && last().outcome === "failed" && last().path === "/admin/save-plan-limits");
  const readsBefore = reads;
  await Promise.all([plan("anna"), plan("bob"), plan("guest:1")]);
  check("within the minute: no read", reads === readsBefore);
  await aMinuteLater();
  const [free, pro, guest] = [await plan("anna"), await plan("bob", true), await plan("guest:1")];
  check(
    "a minute later in force, after one read: only what was changed, and guests have Free's sources",
    reads === readsBefore + 1 &&
      free.limits.chatRequests === 50 &&
      free.limits.searchRequests === 60 &&
      free.limits.maxSources === 12 &&
      guest.limits.chatRequests === 5 &&
      guest.limits.maxSources === 12 &&
      pro.limits.chatRequests === 200 &&
      pro.limits.maxSources === 30
  );
  check("the search page keeps its own results per search", free.limits.maxTopK === 10 && pro.limits.maxTopK === 20);
  database = "fails";
  const { result: kept } = await captureConsole(aMinuteLater);
  check("the database fails later: the last numbers read", kept.free.chatRequests === 50);
  const { result: unread } = await captureConsole(() => call(boss, "plan-limits").catch(() => ({ status: 500 })));
  check("but the admin gets an error, not the numbers in the code", unread.status >= 500);
  database = "ok";
  const viaMcp = await service("save-plan-limits", { plan: "guest", chatRequests: 3 });
  check(
    "through the service too, logged as the MCP",
    viaMcp.status === 200 &&
      last().actorType === "mcp" &&
      last().onBehalfOf === "Claude Code" &&
      last().path === "/api/admin-service/save-plan-limits?plan=guest&chatRequests=5>3" &&
      rows.get("guest")!.max_sources === null
  );
  check("and refuses a wrong number", (await service("save-plan-limits", { plan: "pro", maxSources: 51 })).json.code === "INVALID_REQUEST");

  // A limit below what was used.
  for (let i = 0; i < 9; i++) await annaChat(free); // 10 with the one above
  await service("save-plan-limits", { plan: "free", chatRequests: 4 });
  await aMinuteLater();
  const lowered = await plan("anna");
  const refused = await annaChat(lowered);
  const { chat } = await getBillingUsageSummary("anna", lowered);
  check(
    "a limit below what was used: out of messages, no negative numbers",
    !refused.success && refused.remaining === 0 && chat.used === 4 && chat.remaining === 0 && chat.percentUsed === 100
  );

  // Usage back to zero.
  const count = async (id: string, kind: "chat" | "search", times: number, as: Awaited<ReturnType<typeof plan>>) => {
    for (let i = 0; i < times; i++) await planLimiter(kind, as)!.limit(planKey(kind, as, id));
  };
  await count("anna", "search", 3, lowered);
  await count("bob", "chat", 2, pro);
  await count("bob", "search", 6, pro);
  await count("bob", "chat", 1, lowered); // from before bob was Pro
  const usedBy = async (id: string, isPro = false) => {
    const { limits } = await userLimits({ id, email: `${id}@example.com` }, plan(id, isPro));
    return [limits.chat.used, limits.search.used].join();
  };
  const reset = await call(boss, "reset-usage", { userId: "anna", kind: "chat" });
  check(
    "reset chat: only chat, and the answer and the log say all that was used, also above the limit",
    same(reset.json, { userId: "anna", cleared: { chat: 10 } }) &&
      (await usedBy("anna")) === "0,3" &&
      last().type === "admin-reset-usage" &&
      last().userId === "boss" &&
      last().targetUserId === "anna" &&
      last().path === "/admin/reset-usage?chat=10"
  );
  check("she can write again", (await annaChat(lowered)).success);
  check("nobody else's usage changed", (await usedBy("bob", true)) === "2,6");
  const both = await service("reset-usage", { userId: "bob", kind: "both" });
  check(
    "reset both, through the service: the counter of the plan before too",
    same(both.json.cleared, { chat: 3, search: 6 }) &&
      (await usedBy("bob", true)) === "0,0" &&
      ![...counters.keys()].some((key) => key.includes(":bob:")) &&
      last().targetUserId === "bob" &&
      last().path === "/api/admin-service/reset-usage?chat=3&search=6"
  );
  check("and anna's stay", (await usedBy("anna")) === "1,3");
  await call(boss, "reset-usage", { userId: "anna", kind: "search" });
  check("reset search: only the searches", (await usedBy("anna")) === "1,0");
  const asked = await getChatRateLimiter(lowered)!(new Request("https://chatlds.it/api/chat"), "anna");
  await call(boss, "reset-usage", { userId: "anna", kind: "chat" });
  await asked.giveBack();
  check("reset while an answer is failing: the message given back does not go below zero", asked.success && (await usedBy("anna")) === "0,0");
  const unknown = [await call(boss, "reset-usage", { userId: "nobody", kind: "chat" }), await service("reset-usage", { userId: "nobody", kind: "chat" })];
  check("an unknown user → 404", unknown.every((r) => r.status === 404 && r.json.code === "USER_NOT_FOUND"));
  check("an unknown kind → 400", (await call(boss, "reset-usage", { userId: "anna", kind: "all" })).status === 400);

  // One Redis for production and the previews.
  const env = process.env.VERCEL_ENV;
  const useAll = async () => {
    const as = await plan("anna");
    await count("anna", "chat", 2, as);
    await count("anna", "search", 1, as);
    const req = new Request("https://chatlds.it/api/chat", { headers: { [CLIENT_IP_HEADER]: "203.0.113.7" } });
    return getChatRateLimiter(await plan("guest:1"))!(req, "guest:1");
  };
  const names = () => [...counters.keys()].map((key) => key.replace(/:\d+$/, "")).sort().join(" ");
  counters.clear();
  process.env.VERCEL_ENV = "production";
  await useAll();
  const inProduction = JSON.stringify([...counters]);
  check(
    "production keeps its keys",
    names() ===
      "rag:ratelimit:chat:monthly:free:chat:free:anna rag:ratelimit:chat:monthly:guest-ip:203.0.113.7 " +
        "rag:ratelimit:chat:monthly:guest:chat:guest:guest:1 rag:ratelimit:search:monthly:free:search:free:anna"
  );
  process.env.VERCEL_ENV = "preview";
  const unused = await usedBy("anna");
  await (await useAll()).giveBack();
  const usedInDev = await usedBy("anna");
  const cleared = (await service("reset-usage", { userId: "anna", kind: "both" })).json.cleared;
  for (const key of counters.keys()) if (key.startsWith("rag:ratelimit:dev:") && !counters.get(key)) counters.delete(key);
  check(
    "a preview counts, shows, gives back and clears its own, and leaves production's alone",
    unused === "0,0" &&
      usedInDev === "2,1" &&
      same(cleared, { chat: 2, search: 1 }) &&
      JSON.stringify([...counters].filter(([key]) => key.includes(":monthly:"))) === inProduction
  );
  if (env) process.env.VERCEL_ENV = env;
  else delete process.env.VERCEL_ENV;

  delete process.env.UPSTASH_REDIS_REST_URL;
  const noRedis = await call(boss, "reset-usage", { userId: "anna", kind: "chat" });
  check("without counters it does not say it did", noRedis.status === 503 && noRedis.json.code === "REDIS_NOT_CONFIGURED");

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
