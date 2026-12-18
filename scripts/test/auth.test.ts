/**
 * Sign-in: who a request belongs to (cookie, bearer, neither), sliding sessions,
 * passwords brought over from Clerk, the billing link, and the Clerk bridge. Better
 * Auth runs for real on its in-memory adapter; Clerk and Redis are fakes.
 *
 * Run: `pnpm run test:auth`
 */
import { hashSync } from "bcryptjs";
import { memoryAdapter } from "better-auth/adapters/memory";
import { NextRequest } from "next/server";
import { billingHandoffUrl, redeemHandoff } from "@/lib/auth/billing-handoff";
import { bridgeBrowser, toAuthRows } from "@/lib/auth/clerk-bridge";
import { REMEMBER_COOKIE } from "@/lib/auth/remember";
import { safeRedirect } from "@/lib/auth/safe-redirect";
import { createAuth, startSession } from "@/lib/auth/server";
import { sessionUserId } from "@/lib/auth/user";
import { captureConsole } from "./capture-console";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
const db: Record<string, Record<string, unknown>[]> = {
  user: [],
  session: [],
  account: [],
  verification: [],
};
const auth = createAuth(memoryAdapter(db));
const ORIGIN = "https://chatlds.it";
const call = (path: string, init: RequestInit = {}) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      ...init,
      headers: { host: "chatlds.it", origin: ORIGIN, "content-type": "application/json", ...init.headers },
    })
  );
const cookieOf = (headers: Headers) =>
  headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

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

  // Bridge: an old Clerk session or "stay signed in" cookie becomes ours, then ends.
  const redis: string[] = [];
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "t";
  let owner: string | null = "user_clerk1";
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const answer = ([cmd]: string[]) => {
      redis.push(cmd.toLowerCase());
      return { result: cmd.toLowerCase() === "get" ? owner : 1 };
    };
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  };
  const bridge = async (clerk: { userId: string | null; sessionId: string | null }, remember?: string) => {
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
  const none = { userId: null, sessionId: null };
  const clerkSession = await bridge({ userId: "user_clerk1", sessionId: "sess_1" });
  check(
    "bridge: a Clerk session becomes ours for the same user, and is ended",
    clerkSession.user === "user_clerk1" && clerkSession.revoked === "sess_1"
  );
  const remembered = await bridge(none, "user_clerk1:secret");
  check(
    "bridge: a remembered browser too, and its secret is burned",
    remembered.user === "user_clerk1" && remembered.redis === "get,del"
  );
  owner = "user_other";
  check("bridge: a forged remember cookie does nothing", (await bridge(none, "user_clerk1:secret")).user === null);
  check("bridge: a visitor stays a visitor", (await bridge(none)).user === null);
  const { result: unknown, logged } = await captureConsole(() =>
    bridge({ userId: "user_unknown", sessionId: "sess_2" })
  );
  check(
    "bridge: when it fails, the Clerk session is left alone",
    unknown.user === null && unknown.revoked === "" && logged.length === 1
  );

  check(
    "redirects after sign-in stay on this site",
    safeRedirect("/billing?x=1") === "/billing?x=1" &&
      ["//evil.com", "/\\evil.com", "https://evil.com", "javascript:alert(1)", undefined, ["/a"]].every(
        (value) => safeRedirect(value) === "/chat"
      )
  );

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
