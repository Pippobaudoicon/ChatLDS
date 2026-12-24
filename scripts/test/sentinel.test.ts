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

for (const name of ["BOTID_MODE", "VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "RESEND_API_KEY", "UPSTASH_KV_REST_API_URL"]) {
  delete process.env[name];
}
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "t";
process.env.ADMIN_SERVICE_TOKEN = "service-token";

// Upstash: the few commands Sentinel uses, in memory. The client wants strings in base64.
const redis = new Map<string, string>();
const expires: string[] = [];
const logged = new Set<string>();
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
    case "hmget":
      return args.slice(1).map((field) => redis.get(`${key}#${field}`) ?? null);
    case "hincrby":
      redis.set(`${key}#${args[1]}`, String(Number(redis.get(`${key}#${args[1]}`) ?? 0) + Number(args[2])));
      return 1;
    case "hdel":
      return args.slice(1).filter((field) => redis.delete(`${key}#${field}`)).length;
    case "expire":
      expires.push(args.slice(1).join(" "));
      return 1;
    case "incr":
      redis.set(key, String(Number(redis.get(key) ?? 0) + 1));
      return Number(redis.get(key));
    case "del":
      for (const k of [...redis.keys()]) if (k === key || k.startsWith(`${key}#`)) redis.delete(k);
      return 1;
    case "evalsha": {
      // A rate limit, [left, limit]: always room, but for the rows one address may write a minute.
      const id = args[2].match(/(bot|admin-service|code)-log:.*(?=:\d+$)/)?.[0];
      if (!id) return [59, 60];
      if (logged.has(id)) return [-1, 1];
      logged.add(id);
      return [0, 1];
    }
    default:
      return 1;
  }
};
const encode = (value: unknown): unknown =>
  typeof value === "string" ? Buffer.from(value).toString("base64") : Array.isArray(value) ? value.map(encode) : value;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://redis.test")) throw new Error(`unexpected fetch ${url}`);
  if (redisDown) return Response.json({ error: "ERR max requests limit exceeded" }, { status: 400 });
  const body = JSON.parse(String(init?.body));
  const answer = (command: string[]) => ({ result: encode(run(command.map(String))) });
  return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
};
fakePwned(["breached password"]);
let hibpDown = false;
const online = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (hibpDown && String(url).includes("pwnedpasswords")) throw new Error("offline");
  return online(url, init);
};

// The account deletion (tested in delete-account.test.ts) and Clerk.
const deleted: string[] = [];
const clerk: string[] = [];
let cancelFails = false;
let clerkDeleted = true;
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
    return { clerkDeleted };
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
  const { network } = await import("@/lib/auth/client-ip");
  const { adminService } = await import("@/lib/auth/admin-service");
  const { logRateLimited } = await import("@/lib/auth/events");
  WRONG.waitMs = 10;
  const save = async (event: AuthEvent) => {
    if (logFails) throw new Error("database down");
    events.push(event);
  };
  const auth = createAuth(memoryAdapter(db), undefined, save, "https://admin.chatlds.it");
  const last = () => events.at(-1)!;
  // Codes by email. Without a Resend key they are logged: that is the inbox here.
  const inbox: string[] = [];
  console.info = (line: string) => void inbox.push(line);
  const lastCode = () => inbox.at(-1)?.match(/\b\d{6}\b/)?.[0];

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

  const confirm = (password?: string) => call("/email-otp/verify-email", { email: "new@example.com", otp: lastCode(), password });
  const withBreached = await confirm("breached password");
  check(
    "and with the code of a new account, which stays good; a code alone is enough",
    withBreached.json?.code === "PASSWORD_COMPROMISED" && last().type === "verify-email" && (await confirm()).status === 200
  );

  hibpDown = true;
  const unchecked = await signUp("offline@example.com", "breached password");
  hibpDown = false;
  check(
    "when Have I Been Pwned is down the password goes through, and it is logged",
    unchecked.result.status === 200 && unchecked.logged.some((line) => line.includes("Have I Been Pwned"))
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
    "after 5 from one address even the right password is refused there, logged as blocked",
    locked.status === 429 && locked.json.code === "PASSWORD_ATTEMPTS" && last().outcome === "blocked" && last().reason === "WRONG_PASSWORDS"
  );
  const elsewhere = { "x-vercel-forwarded-for": "198.51.100.1" };
  const slowed = await signIn("bob", undefined, elsewhere);
  check(
    "but works from another address, only slowed down: a stranger can't lock the owner out",
    slowed.status === 200 && events.at(-2)!.outcome === "challenged"
  );
  check("signing in there gives the first address no new tries", (await signIn("bob")).status === 429);
  check("the 15 minutes run from the first wrong password", expires.length > 0 && expires.every((e) => /^900 nx$/i.test(e)));

  // Proving it's them.
  await call("/email-otp/request-password-reset", { email: "bob@example.com" }, elsewhere);
  const reset = await call(
    "/email-otp/reset-password",
    { email: "bob@example.com", otp: lastCode(), password: "bob password" },
    elsewhere
  );
  const fresh = events.length;
  check(
    "a password reset, from any address, lets them in at once where they were blocked",
    reset.status === 200 && (await signIn("bob")).status === 200 && events.slice(fresh).every((e) => e.outcome === "ok")
  );
  for (let i = 0; i < 5; i++) await signIn("bob", "wrong");
  await call("/email-otp/send-verification-otp", { email: "bob@example.com", type: "sign-in" });
  const byCode = await call("/sign-in/email-otp", { email: "bob@example.com", otp: lastCode() });
  check("so does an emailed code from that address", byCode.status === 200 && (await signIn("bob")).status === 200);

  redis.clear();
  await signIn("bob", "wrong");
  await signIn("bob", "wrong");
  await signIn("bob");
  const after = events.length;
  await signIn("bob", "wrong");
  check("the right password starts the account's count again", events.slice(after).every((e) => e.outcome === "failed"));

  // Wrong codes, per account: 20 in 6 hours, from any address.
  redis.clear();
  const tryCodes = async (email: string) => {
    const answers = [];
    for (let i = 0; i < 20; i++) {
      if (i % 3 === 0) await call("/email-otp/send-verification-otp", { email, type: "sign-in" });
      const from = { "x-vercel-forwarded-for": `198.51.100.${i}` };
      answers.push((await call("/sign-in/email-otp", { email, otp: "wrong" }, from)).status);
    }
    const asked = await call("/email-otp/send-verification-otp", { email, type: "sign-in" });
    const given = await call("/sign-in/email-otp", { email, otp: lastCode() });
    return [...answers, asked.status, asked.json.code, given.status, given.json.code].join();
  };
  await call("/email-otp/send-verification-otp", { email: "bob@example.com", type: "sign-in" });
  const onBob = await tryCodes("bob@example.com");
  check(
    "after 20 wrong codes no code is sent or taken, logged as blocked",
    onBob === `${"400,".repeat(20)}429,CODE_ATTEMPTS,429,CODE_ATTEMPTS` && last().reason === "WRONG_CODES" && last().userId === "bob"
  );
  check("one row a minute per address", events.filter((event) => event.reason === "WRONG_CODES").length === 1);
  check("the same answers for an address without an account", (await tryCodes("nobody@example.com")) === onBob);
  check("the password still works", (await signIn("bob")).status === 200);
  check("the 6 hours run from the first wrong code", expires.some((e) => /^21600 nx$/i.test(e)));

  // Per address: a new account each time from the same IP.
  redis.clear();
  for (const id of ["anna", "bob", "carl", "anna", "bob", "anna"]) await signIn(id, "wrong");
  check("a few people's typos don't block a shared address", (await signIn("carl")).status === 200);
  WRONG.blockAddress = 6;
  check("many wrong passwords from one address block it for every account", (await signIn("carl")).status === 429);
  check("another address isn't", (await signIn("carl", undefined, elsewhere)).status === 200);
  WRONG.blockAddress = 30;
  check(
    "an IPv6 address counts as its /64",
    network("2001:db8:1:2:3:4:5:6") === network("2001:db8:1:2::9") &&
      network("2001:db8::1") === "2001:db8:0:0" &&
      network("2001:db8:1:2::9") !== network("2001:db8:1:3::9") &&
      network("203.0.113.7") === "203.0.113.7"
  );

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
  check(
    "and Redis' error, which repeats the command, shows no email or address",
    noRedis.logged.some((line) => line.includes("max requests")) && !/carl@|203\.0\.113/.test(noRedis.logged.join())
  );

  // BotID.
  // From another address each time: one writes a row a minute.
  let address = 0;
  const form = (path: string, origin = "https://chatlds.it", ip = `203.0.113.${++address}`) =>
    new Request(`https://chatlds.it/api/auth${path}`, {
      method: "POST",
      headers: { origin, "x-is-human": "{}", "x-vercel-forwarded-for": ip },
    });
  const bot = async () => ({ isBot: true });
  const human = async () => ({ isBot: false });
  const refused = await botCheck(form("/sign-up/email"), bot, true, save);
  check(
    "BotID: a bot is refused when enforcing, logged as blocked",
    refused?.status === 403 && (await refused.json()).code === "BOT_DETECTED" && last().outcome === "blocked" && last().reason === "BOT" && last().type === "sign-up"
  );
  check(
    "elsewhere only logged as allowed",
    (await botCheck(form("/email-otp/send-verification-otp"), bot, false, save)) === null && last().outcome === "allowed" && last().type === "email-code"
  );
  let asks = 0;
  const counting = async () => (asks++, { isBot: true });
  const noProof = form("/sign-in/email");
  noProof.headers.delete("x-is-human");
  check(
    "without the browser's proof (its script was blocked) it goes on, on production too, and is logged",
    (await botCheck(noProof, counting, true, save)) === null &&
      asks === 0 &&
      last().outcome === "allowed" &&
      last().reason === "BOT_NOT_CHECKED"
  );
  const flood = events.length;
  for (let i = 0; i < 20; i++) {
    const again = form("/sign-in/email", undefined, `2001:db8:1:2::${i}`);
    if (i % 2) again.headers.delete("x-is-human");
    await botCheck(again, bot, i % 4 === 0, save);
  }
  check("20 requests from one address in a minute are one row", events.length === flood + 1);
  const modes = [];
  for (const [mode, env] of [[undefined, "production"], ["log", "production"], ["enforce", "production"], ["enforce", "preview"]]) {
    if (mode) process.env.BOTID_MODE = mode;
    process.env.VERCEL_ENV = env;
    modes.push((await botCheck(form("/sign-in/email"), bot, undefined, save))?.status ?? "on");
  }
  delete process.env.BOTID_MODE;
  delete process.env.VERCEL_ENV;
  check("BOTID_MODE: only `enforce` refuses, and only on production", modes.join() === "on,on,403,on");
  const before = events.length;
  const notChecked = [
    await botCheck(form("/sign-in/email"), human, true, save),
    await botCheck(new Request("https://chatlds.it/api/auth/sign-in/email", { method: "POST" }), counting, true, save),
    await botCheck(form("/sign-in/email", "https://admin.chatlds.it"), counting, true, save),
    await botCheck(form("/sign-out"), counting, true, save),
  ];
  const broken = await captureConsole(() => botCheck(form("/sign-in/email"), () => Promise.reject(new Error("no OIDC")), true, save));
  check(
    "humans, the apps (no Origin), the admin app and other paths go on; so does a BotID failure",
    notChecked.every((r) => r === null) && asks === 0 && broken.result === null && events.length === before
  );

  // The rate limiter's row names an endpoint, not whatever was asked for.
  let client = 0;
  const limitedPath = async (path: string) => {
    const headers = { "x-vercel-forwarded-for": `192.0.2.${++client}` };
    await logRateLimited(new Request(`https://chatlds.it/api/auth${path}`, { headers }), auth.api, save);
    return last().path;
  };
  const paths = [];
  for (const path of ["/sign-in/email?x=1", "/callback/google", "/reset-password/abc", "/no-such-path", "/sign-in/email/more", ""]) {
    paths.push(await limitedPath(path));
  }
  check(
    "rate limit: only Better Auth's own paths are recorded, else `unknown`",
    paths.join() === "/sign-in/email,/callback/:id,/reset-password/:token,unknown,unknown,unknown"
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
  const noCode = await call("/admin/delete-user", { userId: "carl" }, { cookie: cookieOf(await startSession("boss", new Headers(), auth)) });
  check("not without a recent authenticator code", noCode.json.code === "TWO_FACTOR_REQUIRED" && deleted.length === 0);
  const carlRow = db.user.find((u) => u.id === "carl")!;
  carlRow.role = "admin";
  check("not another admin", (await remove("carl")).json.code === "CANNOT_DELETE_ADMIN" && deleted.length === 0);
  carlRow.role = "user";
  cancelFails = true;
  const notCancelled = await captureConsole(() => remove("carl"));
  cancelFails = false;
  check(
    "a subscription that can't be cancelled → 502 DELETE_FAILED, nothing deleted",
    notCancelled.result.status === 502 && notCancelled.result.json.code === "DELETE_FAILED" && deleted.length === 0
  );
  const gone = await remove("carl");
  check(
    "delete → {success: true, clerkDeleted: true}, through deleteAccount, logged with who and whom",
    gone.json?.success === true && gone.json.clerkDeleted === true && deleted.join() === "carl" && last().type === "admin-delete-user" && last().userId === "boss" && last().targetUserId === "carl"
  );

  // Better Auth lists 100 sessions at most: the one to end is after those.
  db.session = db.session.filter((s) => s.userId !== "bob");
  for (let i = 0; i < 102; i++) await startSession("bob", new Headers(), auth);
  const [second, first] = db.session.filter((s) => s.userId === "bob").slice(-2);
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

  check("what people do has no actor type", events.every((e) => !e.actorType));

  // The admin MCP's service endpoints.
  const service = (action: string, body?: object, headers: Record<string, string> = {}) =>
    adminService(
      new Request(`https://chatlds.it/api/admin-service/${action}${body ? "" : "?userId=bob"}`, {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
        headers: { authorization: "Bearer service-token", "x-admin-on-behalf-of": "Claude Code", ...headers },
      }),
      action,
      auth,
      save
    ).then(async (res) => ({ status: res.status, json: await res.json() }));
  const seen = events.length;
  check("service: a wrong token → 401", (await service("ban-user", { userId: "bob" }, { authorization: "Bearer nope" })).status === 401);
  check("logged as blocked", last().type === "admin-service" && last().outcome === "blocked" && last().reason === "UNAUTHORIZED");
  const wrongTokens = events.length;
  check("nor without Bearer", (await service("ban-user", { userId: "bob" }, { authorization: "service-token" })).status === 401);
  check(
    "naming an admin opens nothing without the token",
    (await service("ban-user", { userId: "bob" }, { authorization: "", "x-admin-on-behalf-of": "boss@example.com" })).status === 401
  );
  check("once a minute from one address", events.length === wrongTokens);
  check(
    "no impersonation, no passwords: only the listed actions",
    (await service("impersonate-user", { userId: "bob" })).status === 404 && (await service("set-user-password", { userId: "bob" })).status === 404
  );
  const banned = await service("ban-user", { userId: "bob", banReason: "spam" });
  check(
    "ban: as the admin endpoint (signed out, Clerk), logged as the MCP, not a person, and whom",
    banned.json.user.banned === true &&
      !db.session.some((s) => s.userId === "bob") &&
      clerk.at(-1) === "ban:bob:true" &&
      last().type === "admin-ban" &&
      !last().userId &&
      last().actorType === "mcp" &&
      last().actorLabel === "MCP (AI)" &&
      last().onBehalfOf === "Claude Code" &&
      last().targetUserId === "bob"
  );
  check("can't ban an admin", (await service("ban-user", { userId: "boss" })).json.code === "CANNOT_BAN_ADMIN");
  await service("unban-user", { userId: "bob" });
  const bobRow = db.user.find((u) => u.id === "bob")!;
  check("unban", bobRow.banned === false && clerk.at(-1) === "ban:bob:false");
  const promoted = [];
  for (const role of ["admin", ["admin"], "user,admin"]) promoted.push(await service("set-role", { userId: "bob", role }));
  check("the token can't make an admin (who could impersonate)", promoted.every((p) => p.status === 400) && bobRow.role === "user");
  bobRow.role = "user,admin";
  const demoted = await service("set-role", { userId: "bob", role: "user" });
  check("nor take the role from one", demoted.json.code === "CANNOT_DEMOTE_ADMIN" && bobRow.role === "user,admin");
  bobRow.role = "user";
  const as = async (headers: Record<string, string>) => {
    const { status } = await service("unban-user", { userId: "bob" }, { "x-admin-on-behalf-of": "", ...headers });
    return status === 200 && !last().userId && last().actorType === "mcp" ? last().onBehalfOf : "refused";
  };
  const oldName = await as({ "x-admin-actor": "boss@example.com" }); // both sent: the new one, empty
  const long = await as({ "x-admin-on-behalf-of": "x".repeat(500) });
  check("on behalf of: optional, any text, cut at 200 characters", oldName === null && long?.length === 200);
  const old = await adminService(
    new Request("https://chatlds.it/api/admin-service/unban-user", {
      method: "POST",
      body: JSON.stringify({ userId: "bob" }),
      headers: { authorization: "Bearer service-token", "x-admin-actor": "nobody@example.com" },
    }),
    "unban-user",
    auth,
    save
  );
  check("x-admin-actor still works, but only as that text", old.status === 200 && !last().userId && last().onBehalfOf === "nobody@example.com");
  clerkFails = true;
  const crashed = await service("unban-user", { userId: "bob" }).catch(() => null);
  clerkFails = false;
  check("an unexpected failure is logged too", crashed === null && last().type === "admin-unban" && last().reason === "INTERNAL_ERROR");
  await startSession("bob", new Headers(), auth);
  const bobSession = db.session.find((s) => s.userId === "bob")!;
  const one = await service("revoke-session", { userId: "bob", sessionId: bobSession.id });
  await startSession("bob", new Headers(), auth);
  await service("revoke-user-sessions", { userId: "bob" });
  check(
    "revoke one session, then all (and in Clerk)",
    one.json.success === true && !db.session.some((s) => s.userId === "bob") && clerk.at(-1) === "end:bob"
  );
  const bossSession = async () => {
    await startSession("boss", new Headers(), auth);
    return db.session.filter((s) => s.userId === "boss").at(-1)!;
  };
  const owners = await bossSession();
  const [sessions, inClerk] = [db.session.length, clerk.length];
  const signOuts = [
    await service("revoke-session", { userId: "boss", sessionId: owners.id }),
    await service("revoke-user-sessions", { userId: "boss" }),
  ];
  check(
    "the service doesn't sign an admin out",
    signOuts.every(({ status, json }) => status === 400 && json.code === "CANNOT_REVOKE_ADMIN") &&
      db.session.length === sessions &&
      clerk.length === inClerk &&
      last().outcome === "failed" &&
      last().reason === "CANNOT_REVOKE_ADMIN"
  );
  check(
    "the admin app does",
    (await call("/admin/revoke-session", { userId: "boss", sessionId: owners.id }, boss)).json.success === true &&
      !db.session.includes(owners)
  );
  const limits = await captureConsole(() => service("user-limits"));
  check("limits: GET, same answer as the admin endpoint", limits.result.json.userId === "bob" && limits.result.json.limits.chat.limit > 0);
  check("POST to a GET action → 405", (await service("user-limits", { userId: "bob" })).status === 405);
  clerkDeleted = false;
  const survivor = await service("delete-user", { userId: "anna" });
  check(
    "delete through the service; it says when they are still in Clerk",
    survivor.json.success === true && survivor.json.clerkDeleted === false && deleted.at(-1) === "anna"
  );
  const written = events.slice(seen).filter((e) => e.path?.startsWith("/api/admin-service/"));
  check(
    "every call is in auth_events, but a wrong action or method",
    written.length === 17 && written.every((e) => e.type.startsWith("admin-") && e.actorType === "mcp" && !e.userId)
  );
  delete process.env.ADMIN_SERVICE_TOKEN;
  check("no token set → refused", (await service("unban-user", { userId: "bob" })).status === 503);

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
