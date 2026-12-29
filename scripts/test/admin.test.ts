/**
 * Admin endpoints, two-factor and the sign-in log: who is refused, what opens them, what is
 * written. Better Auth runs for real on its in-memory adapter.
 *
 * Run: `pnpm run test:admin`
 */
import { memoryAdapter } from "better-auth/adapters/memory";
import { hashPassword, symmetricDecrypt } from "better-auth/crypto";
import { adminService } from "@/lib/auth/admin-service";
import type { AuthEvent } from "@/lib/auth/events";
import { getSessionEntitlements } from "@/lib/billing/entitlements";
import { userLimits } from "@/lib/billing/limits";
import { safeRedirect } from "@/lib/auth/safe-redirect";
import { billingHandoffResponse } from "@/lib/auth/billing-handoff";
import { sharedChatsResponse, shareResponse } from "@/lib/chat/share";
import { createAuth, startSession } from "@/lib/auth/server";
import { sessionUserId } from "@/lib/auth/user";
import { cookieOf } from "./browser-cookies";
import { captureConsole } from "./capture-console";
import { fakeGuardrailsTable } from "./fake-guardrails-table";
import { fakePwned } from "./fake-pwned";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
fakePwned();
const table = fakeGuardrailsTable();
// The votes' query, behind the same fetch: what was asked, and the rows the database would give.
type Sent = { query: string; params: unknown[] };
const voteQueries: Sent[] = [];
const voteRows: unknown[][] = [];
const guardrailsFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const sent = String(url).endsWith("/sql") ? (JSON.parse(String(init?.body)) as Sent) : null;
  if (!sent?.query.includes('"rag_message_feedback"')) return guardrailsFetch(url, init);
  voteQueries.push(sent);
  const fields = (voteRows[0] ?? []).map(() => ({ name: "x", dataTypeID: 25 }));
  return Response.json({ command: "SELECT", rowCount: voteRows.length, rows: voteRows, fields });
};
for (const name of ["UPSTASH_REDIS_REST", "UPSTASH_KV_REST_API"]) delete process.env[`${name}_URL`];
for (const name of ["RESEND_API_KEY"]) delete process.env[name];

const ADMIN_APP = "https://admin.chatlds.it";
const db: Record<string, Record<string, unknown>[]> = {
  user: [],
  session: [],
  account: [],
  verification: [],
  twoFactor: [],
};
const events: AuthEvent[] = [];
const bans: string[] = [];
const ended: string[] = [];
let logFails = false;
const auth = createAuth(
  memoryAdapter(db),
  async (id) => void ended.push(id),
  async (event) => {
    if (logFails) throw new Error("database down");
    events.push(event);
  },
  ADMIN_APP,
  async (id, banned) => void bans.push(`${id}:${banned}`)
);

const call = async (path: string, body?: object, headers: Record<string, string> = {}) => {
  const res = await auth.handler(
    new Request(`https://chatlds.it/api/auth${path}`, {
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
      headers: {
        host: "chatlds.it",
        origin: ADMIN_APP,
        "content-type": "application/json",
        "x-vercel-forwarded-for": "203.0.113.7",
        "x-vercel-ip-country": "IT",
        "x-vercel-ip-city": "Forl%C3%AC",
        "user-agent": "Test",
        ...headers,
      },
    })
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
};
/** Signed in without a password, as by Google, an emailed code or the Clerk bridge. */
const sessionOf = async (id: string) => ({ cookie: cookieOf(await startSession(id, new Headers(), auth)) });
const last = () => events.at(-1)!;
/** Whose the app's token is: it signs in with this header, on the hosts that share the cookie. */
const tokenOf = async (headers: Headers) => {
  const token = headers.get("set-auth-token");
  return token && sessionUserId(new Headers({ authorization: `Bearer ${token}` }), auth);
};

void (async () => {
  for (const id of ["boss", "anna", "user_bob"]) {
    const dates = { createdAt: new Date(), updatedAt: new Date() };
    const email = `${id}@example.com`;
    db.user.push({ id, name: id, email, emailVerified: true, role: id === "boss" ? "admin" : "user", ...dates });
    const hash = await hashPassword(`${id} password`);
    db.account.push({ id: `${id}:c`, userId: id, providerId: "credential", accountId: id, password: hash, ...dates });
  }

  // Refused.
  const list = (headers?: Record<string, string>) => call("/admin/list-users?limit=10", undefined, headers);
  const anna = await sessionOf("anna");
  let boss = await sessionOf("boss");
  check("nobody signed in → 401", (await list()).status === 401);
  const refused = await list(anna);
  check(
    "not an admin → 403, and logged with who and from where",
    refused.status === 403 &&
      refused.json.code === "ADMIN_ONLY" &&
      last().type === "admin-refused" &&
      last().outcome === "blocked" &&
      last().userId === "anna" &&
      last().ip === "203.0.113.7" &&
      last().country === "IT" &&
      last().city === "Forlì" &&
      last().userAgent === "Test" &&
      last().path === "/admin/list-users"
  );
  const noTotp = await list(boss);
  check("admin without two-factor → 403", noTotp.status === 403 && noTotp.json.code === "TWO_FACTOR_NOT_ENABLED");
  const limitPaths = ["/admin/user-limits?userId=anna", "/admin/users-near-limit"];
  const codes = async (as: Record<string, string>) =>
    (await Promise.all(limitPaths.map((path) => call(path, undefined, as)))).map((r) => r.json.code).join();
  check(
    "the limits too: not for others, nor for an admin without two-factor",
    (await codes(anna)) === "ADMIN_ONLY,ADMIN_ONLY" &&
      (await codes(boss)) === "TWO_FACTOR_NOT_ENABLED,TWO_FACTOR_NOT_ENABLED"
  );
  check(
    "only admins can turn two-factor on",
    (await call("/two-factor/enable", { password: "anna password" }, anna)).json.code === "ADMIN_ONLY"
  );

  // Turning it on.
  await call("/two-factor/enable", { password: "boss password" }, boss);
  const secret = await symmetricDecrypt({
    key: process.env.BETTER_AUTH_SECRET!,
    data: db.twoFactor[0].secret as string,
  });
  const code = async () => (await auth.api.generateTOTP({ body: { secret } })).code;
  check("turned on but no code given yet → still refused", (await list(boss)).status === 403);
  const wrong = await call("/two-factor/verify-totp", { code: "000000" }, boss);
  check("wrong code → 401, logged", wrong.status === 401 && last().type === "two-factor" && last().userId === "boss");
  const verified = await call("/two-factor/verify-totp", { code: await code() }, boss);
  boss = { cookie: cookieOf(verified.headers) };
  const listed = await list(boss);
  check("after the first code → the list", listed.status === 200 && listed.json.users.length === 3);
  const { result: limits } = await captureConsole(async () => [
    await call(limitPaths[0], undefined, boss),
    await call("/admin/user-limits?userId=nobody", undefined, boss),
  ]);
  check(
    "and one user's limits; an unknown user → 404",
    limits[0].status === 200 && limits[0].json.limits.chat.limit === 40 && limits[1].status === 404
  );
  check(
    "never with a bearer token, though it is a good one",
    (await tokenOf(verified.headers)) === "boss" &&
      (await list({ authorization: `Bearer ${verified.headers.get("set-auth-token")}` })).status === 401
  );

  // Enrolled is not enough: this session has given no code.
  const other = await sessionOf("boss");
  check("another session of the admin, without a code → 403", (await list(other)).json.code === "TWO_FACTOR_REQUIRED");
  check(
    "nor can it read the secret, make backup codes or turn two-factor off",
    (
      await Promise.all(
        ["get-totp-uri", "generate-backup-codes", "disable"].map((path) =>
          call(`/two-factor/${path}`, { password: "boss password" }, other)
        )
      )
    ).every(({ json }) => json.code === "TWO_FACTOR_REQUIRED")
  );
  const selfMade = await call("/update-session", { twoFactorAt: new Date() }, other);
  check("nor mark itself", selfMade.status !== 200 && (await list(other)).status === 403);
  await call("/two-factor/verify-totp", { code: await code() }, other);
  check("with a code it opens", (await list(other)).status === 200);

  // A code is good for 12 hours.
  const HOUR = 60 * 60 * 1000;
  const codeAge = (cookie: string, age: number) => {
    const row = db.session.find((s) => cookie.includes(s.token as string))!;
    row.twoFactorAt = new Date(Date.now() - age);
  };
  codeAge(other.cookie, 12 * HOUR - 60_000);
  const almost = (await list(other)).status;
  codeAge(other.cookie, -HOUR);
  const future = await list(other);
  codeAge(other.cookie, NaN);
  const broken = await list(other);
  check(
    "a time in the future or that is none doesn't count",
    future.json.code === "TWO_FACTOR_REQUIRED" && broken.json.code === "TWO_FACTOR_REQUIRED"
  );
  codeAge(other.cookie, 12 * HOUR + 60_000);
  const stale = await list(other);
  const staleSecret = await call("/two-factor/get-totp-uri", { password: "boss password" }, other);
  await call("/two-factor/verify-totp", { code: await code() }, other);
  check(
    "a code opens the admin for 12 hours, then another is asked for",
    almost === 200 &&
      stale.json.code === "TWO_FACTOR_REQUIRED" &&
      staleSecret.json.code === "TWO_FACTOR_REQUIRED" &&
      (await list(other)).status === 200
  );
  const change = (current: string, next: string) =>
    call("/change-password", { currentPassword: current, newPassword: next }, boss);
  await change("not it", "new boss password");
  const afterWrong = (await list(other)).status;
  await change("boss password", "new boss password");
  check(
    "a new password asks every session for a code again; a failed change doesn't",
    afterWrong === 200 &&
      (await list(boss)).json.code === "TWO_FACTOR_REQUIRED" &&
      (await list(other)).json.code === "TWO_FACTOR_REQUIRED"
  );
  await change("new boss password", "boss password");
  for (const session of [boss, other]) await call("/two-factor/verify-totp", { code: await code() }, session);
  await call("/sign-out", {}, other);
  check(
    "signing out ends the session with its code, not the other sessions'",
    (await list(other)).status === 401 && (await list(boss)).status === 200
  );

  // Password sign-in asks for the code first.
  const signIn = (id: string, pass = `${id} password`) =>
    call("/sign-in/email", { email: `${id}@example.com`, password: pass });
  const half = await signIn("boss");
  check(
    "password sign-in of an admin waits for the code, logged as challenged",
    half.json.twoFactorRedirect === true && last().outcome === "challenged" && last().userId === "boss"
  );
  check("and gives the app no token yet", !half.headers.has("set-auth-token"));
  await call("/two-factor/verify-totp", { code: "000000" }, { cookie: cookieOf(half.headers) });
  check("a wrong code at sign-in is logged with whose", last().outcome === "failed" && last().userId === "boss");
  const full = await call("/two-factor/verify-totp", { code: await code() }, { cookie: cookieOf(half.headers) });
  check("then the code signs in and opens the admin", (await list({ cookie: cookieOf(full.headers) })).status === 200);

  // The log of ordinary sign-ins.
  const ok = await signIn("anna");
  check("sign-in logged", ok.status === 200 && last().type === "sign-in" && last().outcome === "ok" && last().userId === "anna");
  await signIn("anna", "wrong");
  check("wrong password logged, with whose", last().outcome === "failed" && last().reason === "INVALID_EMAIL_OR_PASSWORD" && last().userId === "anna");
  await call("/sign-out", {}, { cookie: cookieOf(ok.headers) });
  check("sign-out logged, with whose", last().type === "sign-out" && last().userId === "anna");
  const app = { authorization: `Bearer ${(await signIn("anna")).headers.get("set-auth-token")}` };
  await call("/sign-out", {}, app);
  check("the app's too", last().type === "sign-out" && last().userId === "anna");
  await call("/sign-out", {}, app);
  check("but nobody's when the session was already over", last().type === "sign-out" && !last().userId);
  await sessionOf("anna");
  check("a session through the Clerk bridge logged", last().type === "sign-in" && last().userId === "anna");
  await captureConsole(() => call("/sign-up/email", { email: "anna@example.com", password: "whatever1", name: "" }));
  check("sign-up with a known email logged as failed", last().type === "sign-up" && last().reason === "EMAIL_EXISTS");
  logFails = true;
  const { result: unlogged, logged } = await captureConsole(() => signIn("anna"));
  logFails = false;
  check("when the log fails, sign-in works", unlogged.status === 200 && logged.length === 1);

  // What an admin does.
  const bob = await sessionOf("user_bob");
  const ban = await call("/admin/ban-user", { userId: "user_bob", banReason: "spam" }, boss);
  check(
    "ban: signed out here, banned in Clerk, logged with who and whom",
    ban.status === 200 &&
      !db.session.some((s) => s.userId === "user_bob") &&
      (await call("/get-session", undefined, bob)).json === null &&
      bans.join() === "user_bob:true" &&
      last().type === "admin-ban" &&
      last().userId === "boss" &&
      last().targetUserId === "user_bob"
  );
  check("a banned user can't sign in", (await signIn("user_bob")).status === 403 && last().outcome === "blocked");
  await call("/admin/unban-user", { userId: "user_bob" }, boss);
  check("unban", (await signIn("user_bob")).status === 200 && bans.at(-1) === "user_bob:false");
  await call("/admin/revoke-user-sessions", { userId: "user_bob" }, boss);
  check("revoking sessions reaches Clerk", ended.join() === "user_bob" && !db.session.some((s) => s.userId === "user_bob"));
  check(
    "deleting a user or setting a password is not for this API",
    (await call("/admin/remove-user", { userId: "anna" }, boss)).status === 403 &&
      (await call("/admin/set-user-password", { userId: "anna", newPassword: "12345678" }, boss)).status === 403
  );
  await sessionOf("user_bob");
  const sessionToken = db.session.at(-1)!.token;
  await call("/admin/revoke-user-session", { sessionToken }, boss);
  check(
    "ending one session logged with whose",
    !db.session.some((s) => s.token === sessionToken) && last().targetUserId === "user_bob"
  );
  const bossRow = db.user.find((u) => u.id === "boss")!;
  bossRow.banned = true;
  check("a banned admin → 403", (await list(boss)).json.code === "BANNED_USER");
  bossRow.banned = false;
  const oddCity = await call("/admin/list-users?limit=1", undefined, { "x-vercel-ip-city": "%ZZ", ...(await sessionOf("anna")) });
  check("a city that can't be decoded is logged as it is", oddCity.status === 403 && last().city === "%ZZ");
  const posing = await call("/admin/impersonate-user", { userId: "anna" }, boss);
  const asAnna = { cookie: cookieOf(posing.headers) };
  const logged1 = last();
  check(
    "impersonation: the user's rights only, and back",
    posing.status === 200 &&
      logged1.userId === "boss" &&
      logged1.targetUserId === "anna" &&
      (await list(asAnna)).json.code === "ADMIN_ONLY" &&
      (await call("/admin/stop-impersonating", {}, asAnna)).json.user.id === "boss"
  );
  const again = await call("/admin/impersonate-user", { userId: "anna" }, boss);

  // Its hour, the billing link and the log.
  const entered = db.session.at(-1)!;
  const until = +(entered.expiresAt as Date);
  const asAgain = cookieOf(again.headers);
  const tokenCookie = asAgain.split("; ").find((c) => c.includes(".session_token="))!;
  const tokenOnly = await call("/get-session", undefined, { cookie: tokenCookie });
  const byApp = await tokenOf(again.headers);
  check(
    "an impersonated session keeps its one-hour limit, with a browser's cookies or the token alone",
    tokenOnly.json.user.id === "anna" && byApp === "anna" && +(entered.expiresAt as Date) === until && until - Date.now() <= 60 * 60 * 1000
  );
  const DAY_MS = 24 * 60 * 60 * 1000;
  const ordinary = await sessionOf("user_bob");
  const ordinaryRow = db.session.at(-1)!;
  ordinaryRow.expiresAt = new Date(Date.now() + 80 * DAY_MS);
  await call("/get-session", undefined, ordinary);
  check("an ordinary session is still renewed to 90 days", +(ordinaryRow.expiresAt as Date) - Date.now() > 89 * DAY_MS);
  const handoff = (cookie: string) =>
    billingHandoffResponse(new Request("https://chatlds.it/api/billing/handoff", { method: "POST", headers: { cookie } }), "anna", auth);
  const linksBefore = db.verification.length;
  const noLink = await handoff(asAgain);
  check(
    "no billing link from an impersonated session",
    noLink.status === 403 && db.verification.length === linksBefore && (await handoff(ordinary.cookie)).status === 200
  );
  const shareAs = async (method: string, cookie: string) =>
    (await shareResponse(new Request("https://chatlds.it/x", { method, headers: { cookie } }), "anna", "not-a-chat", auth)).status;
  check(
    "an impersonated session can't share a chat, update it, stop sharing it or list the links",
    (await Promise.all(["GET", "POST", "PUT", "DELETE"].map((method) => shareAs(method, asAgain)))).every((s) => s === 403) &&
      (await sharedChatsResponse(new Request("https://chatlds.it/x", { headers: { cookie: asAgain } }), "anna", auth)).status === 403 &&
      (await shareAs("POST", ordinary.cookie)) === 404
  );
  const entries = () => events.filter((e) => e.type === "admin-impersonate").length;
  const [sessionsBefore, entriesBefore] = [db.session.length, entries()];
  logFails = true;
  const { result: unrecorded } = await captureConsole(() => call("/admin/impersonate-user", { userId: "anna" }, boss));
  logFails = false;
  check(
    "no entering as a user if it can't be logged; logged once when it can",
    unrecorded.status === 503 &&
      unrecorded.json.code === "EVENT_NOT_LOGGED" &&
      db.session.length === sessionsBefore &&
      (await list(boss)).status === 200 &&
      entries() === entriesBefore &&
      events.filter((e) => e.type === "admin-impersonate" && e.outcome === "ok").length === 2
  );

  await call("/sign-out", {}, { cookie: cookieOf(again.headers) });
  check("signing out as someone else closes the admin too", (await list(boss)).json.code === "TWO_FACTOR_REQUIRED");
  await call("/two-factor/verify-totp", { code: await code() }, boss);
  await call("/admin/set-role", { userId: "anna", role: "admin" }, boss);
  check("set role", db.user.find((u) => u.id === "anna")!.role === "admin");
  const roleOf = (id: string) => db.user.find((u) => u.id === id)!.role;
  const demotions = [];
  // The second as the endpoint would read it too.
  for (const body of [{ userId: "boss", role: "user" }, { userId: ["boss"], role: ["user"] }]) {
    demotions.push(await call("/admin/set-role", body, boss));
  }
  check(
    "an admin keeps their own admin role, so one is always left; the refusal is logged",
    demotions.every(({ status, json }) => status === 400 && json.code === "CANNOT_DEMOTE_YOURSELF") &&
      roleOf("boss") === "admin" &&
      last().type === "admin-refused" &&
      last().reason === "CANNOT_DEMOTE_YOURSELF" &&
      (await call("/admin/set-role", { userId: "boss", role: ["admin"] }, boss)).status === 200
  );
  const bansBefore = bans.length;
  const banAdmin = await call("/admin/ban-user", { userId: "anna" }, boss);
  check(
    "an admin can't be banned",
    banAdmin.json.code === "CANNOT_BAN_ADMIN" && !db.user.find((u) => u.id === "anna")!.banned && bans.length === bansBefore
  );
  await call("/admin/set-role", { userId: "anna", role: "user" }, boss);
  check("another admin's role can be removed", roleOf("anna") === "user");

  // The assistant's rules (src/lib/guardrails).
  table.queries = 0;
  const rule = { title: "Medical Advíce", prompt: "Medical advice:\n- none" };
  const inCode = "talks-and-lessons";
  const paths = ["save", "enable", "disable", "restore", "remove"].map((action) => `/admin/${action}-guardrail`);
  const noCode = await sessionOf("boss");
  const refusals = async (as: Record<string, string>) =>
    (await Promise.all([call("/admin/guardrails", undefined, as), ...paths.map((path) => call(path, { ...rule, id: inCode }, as))]))
      .map((r) => `${r.status} ${r.json.code}`);
  check(
    "rules: read and changed only by an admin who gave a code",
    (await refusals(anna)).every((r) => r === "403 ADMIN_ONLY") &&
      (await refusals(noCode)).every((r) => r === "403 TWO_FACTOR_REQUIRED") &&
      table.queries === 0
  );
  const rules = async () => (await call("/admin/guardrails", undefined, boss)).json.guardrails;
  const loggedRule = (action: string, id: string) =>
    last().type === `admin-${action}-guardrail` && last().outcome === "ok" && last().userId === "boss" && last().path === `/admin/${action}-guardrail?id=${id}`;
  const [original] = await rules();
  const add = await call("/admin/save-guardrail", rule, boss);
  check(
    "add a rule: its id comes from the title, logged with who and which",
    add.json.id === "medical-advice" && loggedRule("save", "medical-advice") && (await rules()).at(-1).added === true
  );
  const twice = await call("/admin/save-guardrail", { ...rule, prompt: "other" }, boss);
  check(
    "not two with the same title; the refusal is logged",
    twice.json.code === "GUARDRAIL_EXISTS" && last().outcome === "failed" && last().reason === "GUARDRAIL_EXISTS" && (await rules()).at(-1).prompt === rule.prompt
  );
  await call("/admin/disable-guardrail", { id: inCode }, boss);
  const offLogged = loggedRule("disable", inCode);
  await call("/admin/save-guardrail", { id: inCode, title: "T", prompt: "Mine" }, boss);
  const [mine] = await rules();
  check("turn off, logged; a new text leaves it off", offLogged && mine.prompt === "Mine" && mine.edited && !mine.enabled);
  await call("/admin/enable-guardrail", { id: inCode }, boss);
  check("turn on, logged", loggedRule("enable", inCode) && (await rules())[0].enabled);
  const wrongButton = [
    await call("/admin/remove-guardrail", { id: inCode }, boss),
    await call("/admin/restore-guardrail", { id: "medical-advice" }, boss),
    await call("/admin/disable-guardrail", { id: "nothing" }, boss),
    await call("/admin/save-guardrail", { ...rule, id: "nothing" }, boss),
  ];
  check(
    "a rule in the code can't be removed, an added one can't be restored, an unknown one can't be changed",
    wrongButton.every((r) => r.json.code === "GUARDRAIL_NOT_FOUND") && table.rows.size === 2
  );
  await call("/admin/disable-guardrail", { id: inCode }, boss);
  await call("/admin/save-guardrail", { id: inCode, title: original.title, prompt: "Mine" }, boss);
  const kept = { ...table.rows.get(inCode) };
  await call("/admin/save-guardrail", { id: inCode, title: original.title, prompt: original.prompt }, boss);
  const back = table.rows.get(inCode);
  check(
    "a title or text saved as in the code is not stored, and the rule stays off",
    kept.title === null && kept.prompt === "Mine" && back?.title === null && back.prompt === null && String(back.enabled) === "false"
  );
  await call("/admin/restore-guardrail", { id: inCode }, boss);
  const restoreLogged = loggedRule("restore", inCode);
  await call("/admin/remove-guardrail", { id: "medical-advice" }, boss);
  check(
    "restore and remove, logged: the rules in the code again",
    restoreLogged && loggedRule("remove", "medical-advice") && JSON.stringify(await rules()) === JSON.stringify([original]) && table.rows.size === 0
  );
  table.set("medical-advice", { enabled: false }); // left by a rule that is no longer in the code
  await call("/admin/save-guardrail", rule, boss);
  check("a new rule is on, also over an old row that was off", (await rules()).at(-1).enabled === true);
  table.rows.clear();
  for (let n = 1; n <= 9; n++) table.set(`r${n}`, { title: `R${n}`, prompt: "x" });
  check("at most ten", (await call("/admin/save-guardrail", rule, boss)).json.code === "TOO_MANY_GUARDRAILS");
  process.env.ADMIN_SERVICE_TOKEN = "service-token";
  const viaMcp = await Promise.all(
    ["guardrails", ...paths.map((path) => path.slice("/admin/".length))].map((action) =>
      adminService(new Request("https://chatlds.it/", { headers: { authorization: "Bearer service-token" } }), action, auth)
    )
  );
  delete process.env.ADMIN_SERVICE_TOKEN;
  check("not for the admin service (MCP)", viaMcp.every((r) => r.status === 404));

  // What a user voted on (src/lib/chat/voted-answers.ts).
  const votes = (as?: Record<string, string>) => call("/admin/voted-answers?userId=anna", undefined, as);
  const pretending = await call("/admin/impersonate-user", { userId: "anna" }, boss);
  check(
    "voted answers: not signed out, not another user, not without a recent code, not impersonating",
    (await votes()).status === 401 &&
      (await votes(await sessionOf("anna"))).json.code === "ADMIN_ONLY" &&
      (await votes(await sessionOf("boss"))).json.code === "TWO_FACTOR_REQUIRED" &&
      (await votes({ cookie: cookieOf(pretending.headers) })).json.code === "ADMIN_ONLY" &&
      voteQueries.length === 0
  );
  const source = { id: "s", text: "the passage", source: "scriptures", score: 1, language: "eng", book: "Alma", chapter: 32, verse: "21", url: "https://example.com/a" };
  // id, feedback, created_at, comment, question, answer_text, the message's sources.
  voteRows.push(
    [2, "down", "2026-12-28 10:00:00", "wrong", "Q", "A", JSON.stringify([source])],
    [1, "up", "2026-12-27 10:00:00", null, null, null, null]
  );
  const seenVotes = (await votes(boss)).json.answers;
  const [sent] = voteQueries;
  check(
    "only the asked user's, newest first, at most 50",
    sent.params.includes("anna") &&
      sent.query.includes('where ("rag_message_feedback"."clerk_user_id" = $') &&
      sent.query.includes('order by "rag_message_feedback"."created_at" desc limit $') &&
      String(sent.params.at(-1)) === "50"
  );
  check(
    "a vote cast before December 26, 2026 12:00 UTC is not returned",
    sent.query.includes('and "rag_message_feedback"."created_at" >= $') && sent.params.includes("2026-12-26T12:00:00.000Z")
  );
  check(
    "sources by name and link only, without their text; an empty copy stays empty",
    JSON.stringify(seenVotes[0].sources) === JSON.stringify([{ label: "Alma 32:21", url: source.url }]) &&
      !JSON.stringify(seenVotes).includes("the passage") &&
      seenVotes[1].question === "" &&
      seenVotes[1].answer === "" &&
      seenVotes[1].comment === ""
  );
  check("no match with a message: no sources", seenVotes[1].sources.length === 0);
  const selected = sent.query.slice(0, sent.query.indexOf(" from "));
  check(
    "of a message only its sources; after a regenerate only if it still says what was voted",
    selected.match(/"rag_messages"\.\w+|"rag_messages"\."\w+"/g)?.join() === '"rag_messages"."sources_json"' &&
      sent.query.includes('(coalesce(jsonb_array_length("rag_messages"."versions_json"), 0) <= 1 or btrim("rag_messages"."content", ') &&
      sent.query.includes('= "rag_message_feedback"."answer_text")') &&
      !sent.query.includes("strpos")
  );
  check(
    "never a message of another user's conversation",
    sent.query.includes('"rag_conversations"."clerk_user_id" = "rag_message_feedback"."clerk_user_id"') &&
      sent.query.includes('"rag_messages"."conversation_id" = "rag_conversations"."id"')
  );
  process.env.ADMIN_SERVICE_TOKEN = "service-token";
  const votesViaMcp = await adminService(new Request("https://chatlds.it/?userId=anna", { headers: { authorization: "Bearer service-token" } }), "voted-answers", auth);
  delete process.env.ADMIN_SERVICE_TOKEN;
  check("voted answers are not for the admin service (MCP)", votesViaMcp.status === 404 && voteQueries.length === 1);

  // The cookie shared with the admin app.
  const set = ok.headers.getSetCookie().filter((c) => c.includes("session_token="));
  check(
    "the session cookie is for all of chatlds.it, and the old one of this host is removed",
    set.length === 2 &&
      /Domain=chatlds\.it/i.test(set[0]) &&
      /Max-Age=7776000/i.test(set[0]) &&
      /Max-Age=0/i.test(set[1]) &&
      !/Domain/i.test(set[1])
  );
  const plain = createAuth(memoryAdapter(db), undefined, async () => {}, null);
  const own = await startSession("anna", new Headers(), plain);
  check("previews and next dev keep the cookie on their host", !own.getSetCookie().some((c) => /Domain/i.test(c)));
  check(
    "sign-in may go back to the admin app, only where there is one",
    safeRedirect(`${ADMIN_APP}/users?x=1`, ADMIN_APP) === `${ADMIN_APP}/users?x=1` &&
      safeRedirect(`${ADMIN_APP}.evil.com/`, ADMIN_APP) === "/chat" &&
      safeRedirect(`${ADMIN_APP}/`, null) === "/chat"
  );

  // The app's token, from every way it signs in.
  check("token: email and password", (await tokenOf((await signIn("user_bob")).headers)) === "user_bob");
  const inbox: string[] = [];
  const { info } = console;
  console.info = (line: string) => void inbox.push(line);
  await call("/email-otp/send-verification-otp", { email: "user_bob@example.com", type: "sign-in" });
  console.info = info;
  const otp = inbox[0]?.match(/\b\d{6}\b/)?.[0];
  const byCode = await call("/sign-in/email-otp", { email: "user_bob@example.com", otp });
  check("token: emailed code", (await tokenOf(byCode.headers)) === "user_bob");
  const bridge = require.resolve("@/lib/auth/clerk-bridge");
  require.cache[bridge] = {
    id: bridge,
    filename: bridge,
    loaded: true,
    exports: {
      clerkUserId: async () => "user_bob",
      sessionForClerkUser: (id: string, headers: Headers) => startSession(id, headers, auth),
    },
  } as NodeJS.Module;
  const { POST: swap } = await import("@/app/api/auth/clerk/route");
  const swapped = await swap(new Request("https://chatlds.it/api/auth/clerk", { method: "POST" }));
  check("token: swapped for a Clerk one", swapped.status === 204 && (await tokenOf(swapped.headers)) === "user_bob");

  // Limits: the app's own counters, only read.
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "t";
  const commands: string[][] = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    // What getRemaining()'s script answers: left, limit. Here 6 were used of any limit.
    const answer = (command: string[]) => {
      commands.push(command.map(String));
      return { result: [Number(command[6]) - 6, Number(command[6])] };
    };
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  };
  const free = getSessionEntitlements("anna", { findByUser: async () => [] } as never, async () => []);
  const seen = await userLimits({ id: "anna", email: "anna@example.com" }, free);
  const { chat, search, signInEmails, playVerify } = seen.limits;
  check(
    "limits of a free user: maximum, used, window, reset",
    seen.plan === "free" &&
      seen.source === null &&
      chat.limit === 40 &&
      chat.used === 6 &&
      chat.percentUsed === 15 &&
      chat.windowMs === 30 * 86_400_000 &&
      chat.resetAt! > Date.now() &&
      search.limit === 60 &&
      signInEmails.limit === 5 &&
      playVerify.limit === 120 &&
      seen.perRequest.maxTopK === 10 &&
      seen.perRequest.maxResponseSources === 10
  );
  // The hash of getRemaining()'s script, which only GETs.
  check(
    "reading the limits counts nothing",
    commands.length === 4 &&
      commands.every(([name, hash]) => /^evalsha$/i.test(name) && hash.startsWith("ee3a3265")) &&
      commands.some((c) => c[3].startsWith("rag:ratelimit:chat:monthly:free:chat:free:anna:"))
  );

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
