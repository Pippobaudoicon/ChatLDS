/**
 * Our Sentinel checks (sentinel.ts), the admin endpoints that delete a user or end one session,
 * and the admin MCP's service endpoints (admin-service.ts). Better Auth runs for real on its
 * in-memory adapter; Upstash, Have I Been Pwned, BotID, Clerk and the account deletion are fakes.
 * It sets every environment variable it reads, so the Vercel build it runs in makes no difference.
 *
 * Run: `pnpm run test:sentinel`
 */
import { memoryAdapter } from "better-auth/adapters/memory";
import { hashPassword, symmetricDecrypt } from "better-auth/crypto";
import type { AuthEvent } from "@/lib/auth/events";
import { cookieOf } from "./browser-cookies";
import { captureConsole } from "./capture-console";
import { fakePwned } from "./fake-pwned";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

for (const name of ["VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "RESEND_API_KEY", "BETTER_AUTH_API_KEY", "UPSTASH_KV_REST_API_URL"]) {
  delete process.env[name];
}
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "t";
process.env.ADMIN_SERVICE_TOKEN = "service-token";

// Upstash: the few commands Sentinel uses, in memory. The client wants strings in base64.
const redis = new Map<string, string>();
let redisDown = false;
const run = ([name, ...args]: string[]): unknown => {
  const [key] = args;
  switch (name.toLowerCase()) {
    case "get":
      return redis.get(key) ?? null;
    case "mget":
      return args.map((k) => redis.get(k) ?? null);
    case "set":
      redis.set(key, args[1]);
      return "OK";
    case "incr":
      redis.set(key, String(Number(redis.get(key) ?? 0) + 1));
      return Number(redis.get(key));
    case "del":
      return Number(redis.delete(key));
    case "evalsha": // the service's rate limit: always room
      return [59, 60];
    default:
      return 1;
  }
};
const encode = (value: unknown): unknown =>
  typeof value === "string" ? Buffer.from(value).toString("base64") : Array.isArray(value) ? value.map(encode) : value;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://redis.test")) throw new Error(`unexpected fetch ${url}`);
  if (redisDown) throw new Error("redis down");
  const body = JSON.parse(String(init?.body));
  const answer = (command: string[]) => ({ result: encode(run(command.map(String))) });
  return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
};
fakePwned(["breached password"]);

// The account deletion (tested in delete-account.test.ts) and Clerk.
const deleted: string[] = [];
const clerk: string[] = [];
let cancelFails = false;
let clerkFails = false;
const stub = (path: string, exports: object) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports } as NodeJS.Module;
};
stub("@/lib/auth/delete-account", {
  deleteAccount: async (id: string) => {
    if (cancelFails) throw new Error("Stripe is down");
    deleted.push(id);
    db.user = db.user.filter((u) => u.id !== id);
  },
});
stub("@/lib/auth/clerk-bridge", {
  endClerkAccess: async (id: string) => void clerk.push(`end:${id}`),
  setClerkBan: async (id: string, banned: boolean) => {
    if (clerkFails) throw new Error("Clerk is down");
    clerk.push(`ban:${id}:${banned}`);
  },
});

const db: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [], twoFactor: [] };
const events: AuthEvent[] = [];
let logFails = false;

void (async () => {
  const { createAuth, startSession } = await import("@/lib/auth/server");
  const { botCheck, WRONG } = await import("@/lib/auth/sentinel");
  const { adminService } = await import("@/lib/auth/admin-service");
  WRONG.waitMs = 10;
  const save = async (event: AuthEvent) => {
    if (logFails) throw new Error("database down");
    events.push(event);
  };
  const auth = createAuth(memoryAdapter(db), undefined, save, "https://admin.chatlds.it");
  const last = () => events.at(-1)!;

  const call = async (path: string, body?: object, headers: Record<string, string> = {}) => {
    const res = await auth.handler(
      new Request(`https://chatlds.it/api/auth${path}`, {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
        headers: {
          origin: "https://admin.chatlds.it",
          "content-type": "application/json",
          "x-vercel-forwarded-for": "203.0.113.7",
          "x-vercel-ip-country": "IT",
          ...headers,
        },
      })
    );
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  };

  for (const id of ["boss", "anna", "bob", "carl"]) {
    const dates = { createdAt: new Date(), updatedAt: new Date() };
    db.user.push({ id, name: id, email: `${id}@example.com`, emailVerified: true, role: id === "boss" ? "admin" : "user", ...dates });
    const password = await hashPassword(`${id} password`);
    db.account.push({ id: `${id}:c`, userId: id, providerId: "credential", accountId: id, password, ...dates });
  }
  const signIn = (id: string, password = `${id} password`, headers?: Record<string, string>) =>
    call("/sign-in/email", { email: `${id}@example.com`, password }, headers);
  const signUp = (email: string, password = "a long fine password") =>
    captureConsole(() => call("/sign-up/email", { email, password, name: "" }));

  // Disposable email.
  const throwaway = await signUp("x@mailinator.com");
  const sub = await signUp("x@mx.yopmail.com");
  check(
    "a disposable email is refused at sign-up, logged as blocked",
    throwaway.result.json?.code === "DISPOSABLE_EMAIL" &&
      sub.result.json?.code === "DISPOSABLE_EMAIL" &&
      last().type === "sign-up" &&
      last().outcome === "blocked" &&
      last().reason === "DISPOSABLE_EMAIL"
  );

  // Breached passwords.
  const breached = await signUp("new@example.com", "breached password");
  check(
    "a breached password is refused at sign-up, logged as blocked",
    breached.result.json?.code === "PASSWORD_COMPROMISED" && last().outcome === "blocked" && last().reason === "PASSWORD_COMPROMISED"
  );
  check("a good password and address sign up", (await signUp("new@example.com")).result.status === 200);
  const anna = { cookie: cookieOf((await signIn("anna")).headers) };
  const change = (newPassword: string) =>
    call("/change-password", { currentPassword: "anna password", newPassword }, anna);
  check(
    "and on password change",
    (await change("breached password")).json?.code === "PASSWORD_COMPROMISED" &&
      last().type === "change-password" &&
      last().outcome === "blocked"
  );

  // Wrong passwords, per account.
  for (let i = 0; i < 3; i++) await signIn("bob", "wrong");
  const counted = events.length;
  await signIn("bob", "wrong");
  check(
    "after 3 wrong passwords the next try is challenged",
    events[counted].outcome === "challenged" && events[counted].reason === "WRONG_PASSWORDS" && events[counted].userId === "bob"
  );
  await signIn("bob", "wrong");
  const locked = await signIn("bob");
  check(
    "after 5 even the right password is refused, logged as blocked",
    locked.status === 429 && locked.json.code === "PASSWORD_ATTEMPTS" && last().outcome === "blocked" && last().reason === "WRONG_PASSWORDS"
  );
  redis.clear();
  await signIn("bob", "wrong");
  await signIn("bob", "wrong");
  await signIn("bob");
  const after = events.length;
  await signIn("bob", "wrong");
  check("the right password starts the account's count again", events.slice(after).every((e) => e.outcome === "failed"));

  // Per address: a new account each time from the same IP.
  redis.clear();
  for (const id of ["anna", "bob", "carl", "anna", "bob"]) await signIn(id, "wrong");
  check("5 wrong passwords from one address block it for every account", (await signIn("carl")).status === 429);
  check("another address isn't", (await signIn("carl", undefined, { "x-vercel-forwarded-for": "198.51.100.1" })).status === 200);

  // Impossible travel.
  redis.clear();
  await signIn("carl");
  const fromItaly = events.length;
  await signIn("carl");
  const sameCountry = events.length === fromItaly + 1;
  await signIn("carl", undefined, { "x-vercel-ip-country": "BR" });
  check(
    "another country within the hour is logged, and let through",
    sameCountry &&
      events.at(-2)!.outcome === "allowed" &&
      events.at(-2)!.reason === "IMPOSSIBLE_TRAVEL:IT" &&
      events.at(-2)!.userId === "carl" &&
      last().outcome === "ok"
  );

  // Nothing here makes a sign-in fail.
  redis.clear();
  logFails = true;
  for (let i = 0; i < 3; i++) await captureConsole(() => signIn("carl", "wrong"));
  const unlogged = await captureConsole(() => signIn("carl"));
  logFails = false;
  redisDown = true;
  const noRedis = await captureConsole(() => signIn("carl"));
  redisDown = false;
  check("when the log or Redis fails, sign-in works", unlogged.result.status === 200 && noRedis.result.status === 200);

  // BotID.
  const form = (path: string, origin = "https://chatlds.it") =>
    new Request(`https://chatlds.it/api/auth${path}`, { method: "POST", headers: { origin, "x-vercel-forwarded-for": "203.0.113.9" } });
  const bot = async () => ({ isBot: true });
  const human = async () => ({ isBot: false });
  const refused = await botCheck(form("/sign-up/email"), bot, true, save);
  check(
    "BotID: a bot is refused on production, logged as blocked",
    refused?.status === 403 && (await refused.json()).code === "BOT_DETECTED" && last().outcome === "blocked" && last().reason === "BOT" && last().type === "sign-up"
  );
  check(
    "elsewhere only logged as allowed",
    (await botCheck(form("/email-otp/send-verification-otp"), bot, false, save)) === null && last().outcome === "allowed" && last().type === "email-code"
  );
  const before = events.length;
  let asked = 0;
  const counting = async () => (asked++, { isBot: true });
  const notChecked = [
    await botCheck(form("/sign-in/email"), human, true, save),
    await botCheck(new Request("https://chatlds.it/api/auth/sign-in/email", { method: "POST" }), counting, true, save),
    await botCheck(form("/sign-in/email", "https://admin.chatlds.it"), counting, true, save),
    await botCheck(form("/sign-out"), counting, true, save),
  ];
  const broken = await captureConsole(() => botCheck(form("/sign-in/email"), () => Promise.reject(new Error("no OIDC")), true, save));
  check(
    "humans, the apps (no Origin), the admin app and other paths go on; so does a BotID failure",
    notChecked.every((r) => r === null) && asked === 0 && broken.result === null && events.length === before
  );

  // The admin endpoints.
  await call("/two-factor/enable", { password: "boss password" }, { cookie: cookieOf((await signIn("boss")).headers) });
  const secret = await symmetricDecrypt({ key: process.env.BETTER_AUTH_SECRET!, data: db.twoFactor[0].secret as string });
  const code = async () => (await auth.api.generateTOTP({ body: { secret } })).code;
  const half = await signIn("boss");
  const boss = { cookie: cookieOf((await call("/two-factor/verify-totp", { code: await code() }, { cookie: cookieOf(half.headers) })).headers) };
  const remove = (userId: string, as = boss) => call("/admin/delete-user", { userId }, as);
  check("delete: not for others", (await remove("carl", anna)).json.code === "ADMIN_ONLY" && deleted.length === 0);
  check("not yourself", (await remove("boss")).json.code === "CANNOT_DELETE_YOURSELF");
  check("unknown user → 404", (await remove("nobody")).status === 404);
  cancelFails = true;
  const notCancelled = await captureConsole(() => remove("carl"));
  cancelFails = false;
  check(
    "a subscription that can't be cancelled → 502 DELETE_FAILED, nothing deleted",
    notCancelled.result.status === 502 && notCancelled.result.json.code === "DELETE_FAILED" && deleted.length === 0
  );
  const gone = await remove("carl");
  check(
    "delete → {success: true}, through deleteAccount, logged with who and whom",
    gone.json?.success === true && deleted.join() === "carl" && last().type === "admin-delete-user" && last().userId === "boss" && last().targetUserId === "carl"
  );

  await startSession("bob", new Headers(), auth);
  const [first, second] = db.session.filter((s) => s.userId === "bob");
  const revoke = (userId: string, sessionId: unknown) => call("/admin/revoke-session", { userId, sessionId }, boss);
  check("revoke a session: another user's id → 404", (await revoke("anna", first.id)).json.code === "SESSION_NOT_FOUND");
  const ended = await revoke("bob", first.id);
  check(
    "by id: only that session ends, logged with whose",
    ended.json?.success === true &&
      !db.session.includes(first) &&
      db.session.includes(second) &&
      last().type === "admin-revoke-sessions" &&
      last().targetUserId === "bob"
  );

  // The admin MCP's service endpoints.
  const service = (action: string, body?: object, headers: Record<string, string> = {}) =>
    adminService(
      new Request(`https://chatlds.it/api/admin-service/${action}${body ? "" : "?userId=bob"}`, {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
        headers: { authorization: "Bearer service-token", "x-admin-actor": "boss@example.com", ...headers },
      }),
      action,
      auth,
      save
    ).then(async (res) => ({ status: res.status, json: await res.json() }));
  const seen = events.length;
  check("service: a wrong token → 401", (await service("ban-user", { userId: "bob" }, { authorization: "Bearer nope" })).status === 401);
  check(
    "an actor who isn't an admin → 403, logged",
    (await service("ban-user", { userId: "bob" }, { "x-admin-actor": "anna@example.com" })).json.code === "ADMIN_ONLY" &&
      last().outcome === "blocked" &&
      last().userId === "anna"
  );
  check(
    "no impersonation, no passwords: only the listed actions",
    (await service("impersonate-user", { userId: "bob" })).status === 404 && (await service("set-user-password", { userId: "bob" })).status === 404
  );
  const banned = await service("ban-user", { userId: "bob", banReason: "spam" });
  check(
    "ban: as the admin endpoint (signed out, Clerk), logged with who and whom",
    banned.json.user.banned === true &&
      !db.session.some((s) => s.userId === "bob") &&
      clerk.at(-1) === "ban:bob:true" &&
      last().type === "admin-ban" &&
      last().userId === "boss" &&
      last().targetUserId === "bob"
  );
  check("can't ban yourself", (await service("ban-user", { userId: "boss" })).json.code === "YOU_CANNOT_BAN_YOURSELF");
  await service("unban-user", { userId: "bob" });
  await service("set-role", { userId: "bob", role: "admin" });
  const bobRow = db.user.find((u) => u.id === "bob")!;
  check("unban and set role", bobRow.banned === false && bobRow.role === "admin" && clerk.at(-1) === "ban:bob:false");
  clerkFails = true;
  const crashed = await service("unban-user", { userId: "bob" }).catch(() => null);
  clerkFails = false;
  check("an unexpected failure is logged too", crashed === null && last().type === "admin-unban" && last().reason === "INTERNAL_ERROR");
  check("an unknown role → 400", (await service("set-role", { userId: "bob", role: "owner" })).status === 400);
  await startSession("bob", new Headers(), auth);
  const bobSession = db.session.find((s) => s.userId === "bob")!;
  const one = await service("revoke-session", { userId: "bob", sessionId: bobSession.id });
  await startSession("bob", new Headers(), auth);
  await service("revoke-user-sessions", { userId: "bob" });
  check(
    "revoke one session, then all (and in Clerk)",
    one.json.success === true && !db.session.some((s) => s.userId === "bob") && clerk.at(-1) === "end:bob"
  );
  const limits = await captureConsole(() => service("user-limits"));
  check("limits: GET, same answer as the admin endpoint", limits.result.json.userId === "bob" && limits.result.json.limits.chat.limit > 0);
  check("POST to a GET action → 405", (await service("user-limits", { userId: "bob" })).status === 405);
  check("delete through the service", (await service("delete-user", { userId: "anna" })).json.success === true && deleted.at(-1) === "anna");
  const written = events.slice(seen).filter((e) => e.path?.startsWith("/api/admin-service/"));
  check(
    "every call is in auth_events, but a wrong token, action or method",
    written.length === 11 && written.every((e) => e.type.startsWith("admin-") && e.userId)
  );
  delete process.env.ADMIN_SERVICE_TOKEN;
  check("no token set → refused", (await service("unban-user", { userId: "bob" })).status === 503);

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
