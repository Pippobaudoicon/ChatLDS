/**
 * Sign-in: who a request belongs to (cookie, bearer, neither), sliding sessions,
 * passwords brought over from Clerk, the billing link, and the Clerk bridge. Better
 * Auth runs for real on its in-memory adapter; Clerk and Redis are fakes.
 *
 * Run: `pnpm run test:auth`. Twice: as a preview, with the session cookie on its own host, and
 * as dev.chatlds.it, where it is shared with the admin app. package.json sets which, so the
 * Vercel build it runs in makes no difference.
 */
import type { BetterAuthOptions } from "better-auth";
import { hashSync } from "bcryptjs";
import { memoryAdapter } from "better-auth/adapters/memory";
import { NextRequest } from "next/server";
import { billingHandoffUrl, redeemHandoff } from "@/lib/auth/billing-handoff";
import { bridgeBrowser, bringOver, clerkUserId, toAuthRows } from "@/lib/auth/clerk-bridge";
import { REMEMBER_COOKIE, forgetAllRemembered } from "@/lib/auth/remember";
import { safeRedirect } from "@/lib/auth/safe-redirect";
import { createAuth, startSession } from "@/lib/auth/server";
import { sessionUserId } from "@/lib/auth/user";
import { cookieOf } from "./browser-cookies";
import { captureConsole } from "./capture-console";
import { fakePwned } from "./fake-pwned";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
fakePwned();
for (const name of ["REDIS_REST", "KV_REST_API"]) delete process.env[`UPSTASH_${name}_URL`];
delete process.env.RESEND_API_KEY;
delete process.env.CLERK_BRIDGE_UNTIL;
const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
const db: Record<string, Record<string, unknown>[]> = {
  user: [],
  session: [],
  account: [],
  verification: [],
};
const accessEnded: string[] = [];
/** What a test does around the calls to the database, named like "delete account". */
type Around = (call: string, data?: Record<string, unknown>) => unknown;
let beforeCall: Around = () => {};
let afterCall: Around = () => {};
const auth = createAuth(
  (options: BetterAuthOptions) => {
    const real = memoryAdapter(db)(options);
    const wrap = (name: "create" | "update" | "delete" | "findOne") => async (args: object) => {
      const { model, data, update } = args as { model: string; data?: object; update?: object };
      await beforeCall(`${name} ${model}`, { ...data, ...update });
      const result = await (real[name] as (args: object) => Promise<unknown>)(args);
      await afterCall(`${name} ${model}`, { ...data, ...update });
      return result;
    };
    const wrapped = { create: wrap("create"), update: wrap("update"), delete: wrap("delete"), findOne: wrap("findOne") };
    return { ...real, ...wrapped } as typeof real;
  },
  async (userId) => void accessEnded.push(userId),
  async () => {} // the sign-in log: admin.test.ts
);
const ORIGIN = "https://chatlds.it";
const call = (path: string, init: RequestInit = {}) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      ...init,
      headers: { host: "chatlds.it", origin: ORIGIN, "content-type": "application/json", ...init.headers },
    })
  );

// What Clerk's API returns, as far as the import reads it.
const clerkUser = {
  id: "user_clerk1",
  firstName: "Anna",
  lastName: "Rossi",
  hasImage: false,
  imageUrl: "https://img.clerk.com/x",
  primaryEmailAddressId: "idn_2",
  emailAddresses: [
    { id: "idn_1", emailAddress: "old@example.com", verification: { status: "verified" } },
    { id: "idn_2", emailAddress: "Anna@Example.com", verification: { status: "verified" } },
  ],
  externalAccounts: [
    { id: "eac_1", provider: "oauth_google", providerUserId: "1234567890" },
    { id: "eac_2", provider: "oauth_github", providerUserId: "gh" },
  ],
  createdAt: 1_760_000_000_000,
  updatedAt: 1_760_000_000_000,
} as unknown as Parameters<typeof toAuthRows>[0];

void (async () => {
  // Import: same id, primary email, Google link, bcrypt password.
  const rows = toAuthRows(clerkUser, hashSync("old password", 4));
  check(
    "a Clerk user keeps id, primary email, Google link and password",
    rows.user.id === "user_clerk1" &&
      rows.user.email === "anna@example.com" &&
      rows.user.emailVerified &&
      rows.user.name === "Anna Rossi" &&
      rows.accounts.map((a) => `${a.providerId}:${a.accountId}`).join() ===
        "google:1234567890,credential:user_clerk1"
  );
  db.user.push(rows.user);
  db.account.push(...rows.accounts);

  const signIn = (password: string) =>
    call("/sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email: "anna@example.com", password }),
    });
  const { result: statuses } = await captureConsole(async () => [
    (await signIn("old password")).status,
    (await signIn("wrong password")).status,
  ]);
  check("the Clerk password still signs in, a wrong one doesn't", statuses.join() === "200,401");

  // Who is calling.
  const headers = await startSession("user_clerk1", new Headers(), auth);
  const cookie = cookieOf(headers);
  const token = headers.get("set-auth-token") ?? "";
  const who = (h: Record<string, string>) => sessionUserId(new Headers(h), auth);
  check("cookie → user", (await who({ cookie })) === "user_clerk1");
  check("bearer token → user", (await who({ authorization: `Bearer ${token}` })) === "user_clerk1");
  check("nothing → null", (await who({})) === null);
  const rawToken = db.session.at(-1)!.token as string;
  check(
    "unsigned, forged and foreign (Clerk) tokens → null",
    (await who({ authorization: `Bearer ${rawToken}` })) === null &&
      (await who({ authorization: `Bearer ${rawToken}.${"A".repeat(43)}=` })) === null &&
      (await who({ authorization: "Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyX2NsZXJrMSJ9.c2ln" })) === null &&
      (await who({ cookie: cookie.replace(rawToken, "x".repeat(32)) })) === null
  );
  check(
    "a session can't be started over HTTP",
    (await call("/start-session", { method: "POST", body: '{"userId":"user_clerk1"}' })).status === 404
  );

  // Sliding: 90 days from the last use, and the browser's cookie moves with it.
  const session = db.session.at(-1)!;
  const expiry = () => (session.expiresAt as Date).getTime();
  const age = () => (session.expiresAt = new Date(Date.now() + 50 * DAY));
  age();
  await who({ cookie });
  check("a page render leaves the expiry to the browser's own call", expiry() < Date.now() + 51 * DAY);
  const refreshed = await call("/get-session", { headers: { cookie } });
  check(
    "get-session extends the session and the cookie to 90 days",
    expiry() > Date.now() + 89 * DAY &&
      !!refreshed.headers.getSetCookie().find((c) => /session_token=.*Max-Age=7776000/i.test(c))
  );
  age();
  await who({ authorization: `Bearer ${token}` });
  check("any request of the app extends its session", expiry() > Date.now() + 89 * DAY);
  session.expiresAt = new Date(now.getTime() - DAY);
  check("an expired session → null", (await who({ cookie })) === null);

  // Billing link: once, within a minute.
  const link = new URL(await billingHandoffUrl("user_clerk1", "https://dev.chatlds.it/api/x", auth));
  const linkToken = link.searchParams.get("token")!;
  check(
    "billing link: on the request's origin, works once",
    link.origin === "https://dev.chatlds.it" &&
      (await redeemHandoff(linkToken, auth)) === "user_clerk1" &&
      (await redeemHandoff(linkToken, auth)) === null &&
      (await redeemHandoff("", auth)) === null
  );
  const late = new URL(await billingHandoffUrl("user_clerk1", ORIGIN, auth));
  db.verification.at(-1)!.expiresAt = new Date(Date.now() - 1000);
  check("billing link: not after it expired", (await redeemHandoff(late.searchParams.get("token")!, auth)) === null);

  // Codes by email. Without a Resend key they are logged: that is the inbox here.
  const inbox: string[] = [];
  console.info = (line: string) => void inbox.push(line);
  const post = (path: string, body: object) =>
    call(path, { method: "POST", body: JSON.stringify(body) });
  const askCode = (email: string) =>
    post("/email-otp/send-verification-otp", { email, type: "sign-in" });
  check(
    "asking for a code doesn't make an account, nor tell that there is none",
    (await askCode("nobody@example.com")).status === 200 && inbox.length === 0 && db.user.length === 1
  );
  await post("/email-otp/request-password-reset", { email: "anna@example.com" });
  const code = inbox[0]?.match(/\b\d{6}\b/)?.[0];
  await startSession("user_clerk1", new Headers(), auth);
  const reset = await post("/email-otp/reset-password", {
    email: "anna@example.com",
    otp: code,
    password: "new password",
  });
  check(
    "a password reset ends every session here, and the user's access through Clerk",
    reset.status === 200 && db.session.length === 0 && accessEnded.join() === "user_clerk1"
  );
  accessEnded.length = 0;
  const here = cookieOf(await startSession("user_clerk1", new Headers(), auth));
  const there = cookieOf(await startSession("user_clerk1", new Headers(), auth));
  const signOutOthers = (h: Record<string, string>) =>
    call("/revoke-other-sessions", { method: "POST", body: "{}", headers: h });
  const anonymous = await signOutOthers({});
  const endedByAnonymous = accessEnded.length;
  await signOutOthers({ cookie: here });
  check(
    "signing out other devices keeps this one and ends the access through Clerk",
    anonymous.status === 401 &&
      endedByAnonymous === 0 &&
      accessEnded.join() === "user_clerk1" &&
      (await who({ cookie: here })) === "user_clerk1" &&
      (await who({ cookie: there })) === null
  );
  // Confirming a new account: the password is the one of whoever has the code.
  const lastCode = () => inbox.at(-1)?.match(/\b\d{6}\b/)?.[0];
  const signUp = (email: string, password: string) => post("/sign-up/email", { email, password, name: "" });
  const passwordOpens = async (email: string, password: string) =>
    (await captureConsole(() => post("/sign-in/email", { email, password }))).result.status;
  /** Sign-ups in this order, then a new code, given with `typed` (released apps don't send it). */
  const confirm = async (email: string, signUps: string[], typed?: string) => {
    const answers = [];
    for (const password of signUps) answers.push((await signUp(email, password)).status);
    answers.push((await post("/email-otp/send-verification-otp", { email, type: "email-verification" })).status);
    answers.push((await post("/email-otp/verify-email", { email, otp: lastCode(), password: typed })).status);
    const works = [];
    for (const password of ["owner password", "other password"]) works.push(await passwordOpens(email, password));
    return `${answers.every((status) => status === 200)} ${works}`;
  };
  const [mine, other] = ["owner password", "other password"];
  const ordinary = await confirm("site-once@example.com", [mine], mine);
  check("sign-up, code, password sign-in", ordinary === "true 200,401");
  const website = [
    await confirm("site-other-first@example.com", [other, mine], mine),
    await confirm("site-other-last@example.com", [mine, other], mine),
    await confirm("site-only-other@example.com", [other], mine),
  ];
  check(
    "website: whatever the order of two sign-ups, only the password sent with the code works",
    website.every((result) => result === "true 200,401")
  );
  const appSame = [await confirm("app-once@example.com", [mine]), await confirm("app-twice@example.com", [mine, mine])];
  check(
    "released apps (no password with the code): one sign-up, or the same one twice, keeps its password",
    appSame.every((result) => result === "true 200,401")
  );
  const appDifferent = [
    await confirm("app-other-first@example.com", [other, mine]),
    await confirm("app-other-last@example.com", [mine, other]),
    await confirm("app-other-both@example.com", [other, mine, other]),
  ];
  check(
    "released apps: after two sign-ups with different passwords neither is kept",
    appDifferent.every((result) => result === "true 401,401")
  );
  const verifiedAgain = await confirm("site-once@example.com", [other], other);
  check("a confirmed account keeps its password, whoever signs up again", verifiedAgain === "true 200,401");

  // Proving the address any way leaves nothing from before.
  const left: string[] = [];
  for (const way of ["verify-email", "reset-password", "sign-in"]) {
    const email = `linked-${way}@example.com`;
    await signUp(email, other);
    const { id: userId } = db.user.at(-1) as { id: string };
    db.account.push({ id: `${way}:g`, userId, providerId: "google", accountId: way, createdAt: now, updatedAt: now });
    const old = cookieOf(await startSession(userId, new Headers(), auth));
    if (way === "reset-password") await post("/email-otp/request-password-reset", { email });
    else await post("/email-otp/send-verification-otp", { email, type: way === "sign-in" ? way : "email-verification" });
    const path = way === "sign-in" ? "/sign-in/email-otp" : `/email-otp/${way}`;
    const { status, headers: answer } = await post(path, { email, otp: lastCode(), password: mine });
    const signedIn = way === "reset-password" || (await who({ cookie: cookieOf(answer) })) === userId;
    const links = db.account.filter((account) => account.userId === userId && account.providerId === "google").length;
    left.push(`${status} ${signedIn} ${links} ${await who({ cookie: old })} ${await passwordOpens(email, other)}`);
  }
  check(
    "a code for a new account, a reset or a sign-in: no Google link, session or password from before",
    left.every((result) => result === "200 true 0 null 401")
  );

  // The same when something fails, or happens, in the middle of it.
  const askToConfirm = async (email: string) => {
    await post("/email-otp/send-verification-otp", { email, type: "email-verification" });
    return lastCode();
  };
  const opens = async (email: string) => `${await passwordOpens(email, mine)},${await passwordOpens(email, other)}`;
  const once = (name: string, act: Around): Around => {
    let done = false;
    return async (call, data) => {
      if (done || call !== name) return;
      done = true;
      await act(call, data);
    };
  };
  const retried: string[] = [];
  for (const failing of ["delete account", "create account"]) {
    const email = `${failing.replace(" ", "-")}@example.com`;
    await signUp(email, other);
    const otp = await askToConfirm(email);
    beforeCall = once(failing, () => {
      throw new Error("database down");
    });
    const { result: failed } = await captureConsole(() => post("/email-otp/verify-email", { email, otp, password: mine }));
    beforeCall = () => {};
    const again = await post("/email-otp/verify-email", { email, otp: await askToConfirm(email), password: mine });
    retried.push(`${failed.status} ${again.status} ${await opens(email)}`);
  }
  check("confirming that failed halfway is done in full with a new code", retried.every((result) => result === "500 200 200,401"));

  await signUp("moment@example.com", other);
  const momentCode = await askToConfirm("moment@example.com");
  const momentId = (db.user.at(-1) as { id: string }).id;
  let answered = () => {};
  const answer = new Promise<void>((resolve) => (answered = resolve));
  let meanwhile: Promise<Response> | undefined;
  afterCall = once("update user", () => {
    meanwhile = call("/sign-in/email", {
      method: "POST",
      headers: { "user-agent": "another browser" },
      body: JSON.stringify({ email: "moment@example.com", password: other }),
    });
  });
  // Its session, if it gets one, comes last of all.
  beforeCall = (name, data) => (name === "create session" && data?.userAgent === "another browser" ? answer : undefined);
  const { result: atThatMoment } = await captureConsole(async () => {
    const { status } = await post("/email-otp/verify-email", { email: "moment@example.com", otp: momentCode, password: mine });
    answered();
    return `${status} ${(await meanwhile)?.status}`;
  });
  beforeCall = afterCall = () => {};
  check(
    "a sign-in that overlaps with a confirmation goes by the new password only",
    atThatMoment === "200 401" && db.session.filter((row) => row.userId === momentId).length === 1
  );

  await signUp("twice@example.com", other);
  const firstCode = await askToConfirm("twice@example.com");
  await post("/email-otp/send-verification-otp", { email: "twice@example.com", type: "sign-in" });
  const signInCode = lastCode();
  afterCall = once("findOne user", async () => {
    await post("/sign-in/email-otp", { email: "twice@example.com", otp: signInCode });
    await post("/email-otp/request-password-reset", { email: "twice@example.com" });
    await post("/email-otp/reset-password", { email: "twice@example.com", otp: lastCode(), password: mine });
  });
  const second = await post("/email-otp/verify-email", { email: "twice@example.com", otp: firstCode, password: other });
  afterCall = () => {};
  check("an account confirmed meanwhile another way keeps its password", `${second.status} ${await opens("twice@example.com")}` === "200 200,401");

  // A second sign-up that is still running when the account is confirmed or reset.
  const running: string[] = [];
  for (const way of ["verify-email", "reset-password"]) {
    const email = `running-${way}@example.com`;
    await signUp(email, mine);
    if (way === "reset-password") await post("/email-otp/request-password-reset", { email });
    else await askToConfirm(email);
    const body = { email, otp: lastCode(), ...(way === "reset-password" && { password: mine }) };
    let status = 0;
    // The read before it compares the passwords (Better Auth's own are in a transaction, not seen here).
    afterCall = once("findOne user", async () => {
      status = (await post(`/email-otp/${way}`, body)).status;
    });
    await signUp(email, other);
    afterCall = () => {};
    running.push(`${status} ${await opens(email)}`);
  }
  check("a sign-up that overlaps with a confirmation or a reset leaves the password in place", running.every((result) => result === "200 200,401"));

  const answerTo = async (email: string) => {
    const res = await signUp(email, "yet another password");
    const { token, user } = await res.json();
    // The in-memory database leaves out what a real one gives as null.
    const same = Object.entries(user).filter(([key, value]) => value !== null && !["id", "email", "createdAt", "updatedAt"].includes(key));
    return `${res.status} ${token} ${JSON.stringify(same)}`;
  };
  await signUp("waiting@example.com", other);
  const answers = [await answerTo("never-seen@example.com"), await answerTo("waiting@example.com"), await answerTo("anna@example.com")];
  check("sign-up answers the same to a new, a waiting and a confirmed address", new Set(answers).size === 1);
  const short = await post("/email-otp/verify-email", { email: "waiting@example.com", otp: lastCode(), password: "short" });
  check("a password too short for sign-up is refused with the code too", (await short.json()).code === "PASSWORD_TOO_SHORT");
  const unused = ["/send-verification-email", "/forget-password/email-otp", "/email-otp/check-verification-otp", "/get-access-token", "/refresh-token", "/account-info"];
  const closed = await Promise.all(unused.map(async (path) => (await post(path, { email: "anna@example.com" })).status));
  check("what nobody uses is closed: other ways to a code, an account's Google tokens", closed.join() === "404,404,404,404,404,404");
  check(
    "sign-up: 60 an hour from one address",
    JSON.stringify(auth.options.rateLimit.customRules["/sign-up/email"]) === '{"window":3600,"max":60}'
  );
  const previews = (hosts: string[]) => hosts.some((host) => host.endsWith(".vercel.app"));
  const onPreview = previews(auth.options.baseURL.allowedHosts);
  process.env.VERCEL_ENV = "production";
  const onProduction = previews(createAuth(memoryAdapter(db)).options.baseURL.allowedHosts);
  process.env.VERCEL_ENV = "preview";
  check("vercel.app hosts are trusted on previews, not on production", onPreview && !onProduction);

  const { result: refused } = await captureConsole(() =>
    auth.options.rateLimit.customStorage.consume("ip|/sign-in/email", { max: 3, window: 10 })
  );
  check("without Redis the production rate limiter refuses", !refused.allowed);

  // Bridge: an old Clerk session or "stay signed in" cookie becomes ours, then ends.
  const redis: string[] = [];
  const marks = new Set<string>();
  let emails = 0;
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "t";
  let owner: string | null = "user_clerk1";
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const answer = ([name, key, ...args]: string[]) => {
      const cmd = name.toLowerCase();
      redis.push(cmd);
      if (cmd === "mget") return { result: [owner, marks.has(args[0]) ? 1 : null] };
      if (cmd === "get") return { result: marks.has(key) ? 1 : null };
      if (cmd === "set") marks.add(key);
      // The rate limiter's scripts: what is left, -1 when nothing is. Reading it has an argument less.
      if (cmd === "evalsha" && args.length === 7) return { result: [5 - emails, 5] };
      if (cmd === "evalsha") return { result: [Math.max(-1, 4 - emails++), 5] };
      return { result: 1 };
    };
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  };
  type Clerk = { userId: string | null; sessionId: string | null; sessionClaims: { azp?: string } | null };
  const clerk = (userId: string, sessionId: string, azp?: string): Clerk => ({
    userId,
    sessionId,
    sessionClaims: { azp },
  });
  const bridge = async (clerk: Clerk, remember?: string) => {
    const revoked: string[] = [];
    redis.length = 0;
    const req = new NextRequest(`${ORIGIN}/chat`, {
      headers: remember ? { cookie: `${REMEMBER_COOKIE}=${remember}` } : {},
    });
    const cookies = await bridgeBrowser(
      req,
      (async () => clerk) as never,
      (userId, h) => startSession(userId, h, auth),
      async (id) => void revoked.push(id)
    );
    const user = cookies && (await who({ cookie: cookieOf(new Headers(cookies.map((c): [string, string] => ["set-cookie", c]))) }));
    return { user, revoked: revoked.join(), redis: redis.join() };
  };
  const none: Clerk = { userId: null, sessionId: null, sessionClaims: null };
  const clerkSession = await bridge(clerk("user_clerk1", "sess_1", ORIGIN));
  check(
    "bridge: a Clerk session becomes ours for the same user, and is ended",
    clerkSession.user === "user_clerk1" && clerkSession.revoked === "sess_1"
  );
  const remembered = await bridge(none, "user_clerk1:secret");
  check(
    "bridge: a remembered browser too, and its secret is burned",
    remembered.user === "user_clerk1" && remembered.redis === "mget,del"
  );
  await forgetAllRemembered("user_clerk1");
  check(
    "bridge: after a password reset a remembered browser isn't",
    (await bridge(none, "user_clerk1:secret")).user === null
  );
  marks.clear();
  owner = "user_other";
  check("bridge: a forged remember cookie does nothing", (await bridge(none, "user_clerk1:secret")).user === null);
  check("bridge: a visitor stays a visitor", (await bridge(none)).user === null);
  const { result: unknown, logged } = await captureConsole(() =>
    bridge(clerk("user_unknown", "sess_2"))
  );
  check(
    "bridge: when it fails, the Clerk session is left alone",
    unknown.user === null && unknown.revoked === "" && logged.length === 1
  );

  const clerkSays = (azp?: string) => clerkUserId(async () => clerk("user_clerk1", "sess_1", azp));
  const foreign = await bridge(clerk("user_clerk1", "sess_3", "https://evil.com"));
  check(
    "Clerk tokens: ours and the app's (no azp) are accepted, another site's are not",
    (await clerkSays(ORIGIN)) === "user_clerk1" &&
      (await clerkSays()) === "user_clerk1" &&
      (await clerkSays("https://evil.com")) === null &&
      foreign.user === null &&
      foreign.revoked === ""
  );

  // Someone the import missed.
  let loads = 0;
  const bring = (user: object, save: () => Promise<void>) =>
    captureConsole(() =>
      bringOver("user_late", async () => (loads++, { ...clerkUser, ...user } as typeof clerkUser), save)
    );
  const taken = async () => {
    throw new Error("Failed query", { cause: Object.assign(new Error(), { code: "23505" }) });
  };
  check("bridge: a user the import missed is brought over", (await bring({}, async () => {})).result);
  const first = await bring({}, taken);
  const again = await bring({}, taken);
  check(
    "bridge: an email with another account is logged once and not tried again",
    !first.result && first.logged.length === 1 && !again.result && again.logged.length === 0 && loads === 2
  );
  marks.clear();
  let stored = false;
  const banned = await bring({ banned: true }, async () => void (stored = true));
  check("bridge: a banned user is not brought over", !banned.result && !stored);

  owner = "user_clerk1";
  marks.clear();
  process.env.CLERK_BRIDGE_UNTIL = new Date(Date.now() + DAY).toISOString();
  const before = await clerkSays(ORIGIN);
  process.env.CLERK_BRIDGE_UNTIL = new Date(Date.now() - 1000).toISOString();
  check(
    "after CLERK_BRIDGE_UNTIL Clerk tokens and remember cookies are refused",
    before === "user_clerk1" &&
      (await clerkSays(ORIGIN)) === null &&
      (await bridge(clerk("user_clerk1", "sess_4", ORIGIN), "user_clerk1:secret")).user === null
  );

  inbox.length = 0;
  emails = 0;
  const { result: asked } = await captureConsole(async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await askCode("anna@example.com")).status);
    return statuses;
  });
  check(
    "5 emails an hour to one address, then none, with the same answer",
    inbox.length === 5 && asked.every((status) => status === 200)
  );
  const fifth = await post("/sign-in/email-otp", { email: "anna@example.com", otp: lastCode() });
  check("and the last code that arrived still works", fifth.status === 200);
  inbox.length = 0;
  emails = 0;
  await signUp("tries@example.com", mine);
  for (let i = 0; i < 6; i++) await passwordOpens("tries@example.com", mine);
  const kept = await post("/email-otp/verify-email", { email: "tries@example.com", otp: lastCode(), password: mine });
  check("so does it when signing in before the email is confirmed asks for more", inbox.length === 5 && kept.status === 200);

  const notPaths = ["/.//example.com/x", "/%2e//example.com", "https://chatlds.invalid//example.com"];
  check(
    "redirects after sign-in stay on this site",
    safeRedirect("/billing?x=1") === "/billing?x=1" &&
      [...notPaths, "//evil.com", "/\\evil.com", "https://evil.com", "javascript:alert(1)", undefined, ["/a"]].every(
        (value) => safeRedirect(value) === "/chat"
      )
  );

  // Names: at most 100 characters.
  const long = "n".repeat(101);
  const tooLong = await post("/sign-up/email", { email: "long@example.com", password: "a long password", name: long });
  check(
    "sign-up refuses a longer name",
    tooLong.status === 400 &&
      (await tooLong.json()).code === "INVALID_NAME" &&
      !db.user.some((user) => user.email === "long@example.com")
  );
  const typing = cookieOf(await startSession("user_clerk1", new Headers(), auth));
  const rename = async (name: unknown) =>
    (await call("/update-user", { method: "POST", body: JSON.stringify({ name }), headers: { cookie: typing } })).status;
  const named = () => db.user.find((user) => user.id === "user_clerk1")!.name as string;
  check(
    "so does update-user, and anything that isn't text",
    (await rename(long)) === 400 &&
      (await rename([long])) === 400 &&
      (await rename("n".repeat(100))) === 200 &&
      named().length === 100
  );
  db.user.find((user) => user.id === "user_clerk1")!.name = long;
  const longNamed = await call("/get-session", { headers: { cookie: typing } });
  check("an account with a longer name from before goes on", (await longNamed.json()).user.name === long && named() === long);
  // What a Google sign-in calls to make the account.
  const { internalAdapter } = await auth.$context;
  const google = await internalAdapter.createUser(
    { name: long, email: "google@example.com", emailVerified: true },
    { method: "test" }
  );
  check(
    "a longer name from Google or Clerk is cut, not refused, and never inside an emoji",
    google.name === "n".repeat(100) &&
      toAuthRows({ ...clerkUser, firstName: long } as typeof clerkUser).user.name === "n".repeat(100) &&
      toAuthRows({ ...clerkUser, firstName: `${"n".repeat(99)}\u{1F600}`, lastName: null } as typeof clerkUser).user.name ===
        "n".repeat(99)
  );

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
