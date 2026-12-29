/**
 * Guest (signed-out) access: the cookie → guest id boundary and the guest quota.
 *
 * Run: `pnpm run test:guest`
 */
import { CLIENT_IP_HEADER } from "@/lib/auth/client-ip";
import { guestIdFromCookie, isGuestId } from "@/lib/auth/guest";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import { chatRequestSchema, feedbackRequestSchema, userSettingsSchema } from "@/lib/api/validation";
import { limitRoute, rateLimitedResponse } from "@/lib/chat/rate-limit";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

const uuid = "3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f";
check("valid uuid cookie → guest id", guestIdFromCookie(uuid) === `guest:${uuid}`);
check("missing cookie → null", guestIdFromCookie(undefined) === null);
check("non-uuid cookie → null", guestIdFromCookie("user_2abc") === null);
check("injected cookie → null", guestIdFromCookie(`${uuid}' OR 1=1`) === null);
check("guest id detected", isGuestId(`guest:${uuid}`));
check("account id is not a guest", !isGuestId("user_2abcDEF"));

// PUT /api/settings: released Android builds may still send the removed consent field.
check("consent true accepted", userSettingsSchema.safeParse({ sensitiveDataConsent: true }).success);
check("consent withdraw accepted", userSettingsSchema.safeParse({ sensitiveDataConsent: false }).success);
check("consent must be boolean", !userSettingsSchema.safeParse({ sensitiveDataConsent: "yes" }).success);
check(
  "old app body (style only) still valid",
  userSettingsSchema.safeParse({ defaultResponseStyle: "balanced" }).success
);

// Feedback: released clients still send `sources`, whatever is in it; it is dropped, not refused.
const rated = feedbackRequestSchema.safeParse({ conversationId: uuid, feedback: "down", sources: "anything" });
check("feedback ignores client sources", rated.success && !("sources" in rated.data));

const ask = (length: number) =>
  chatRequestSchema.safeParse({ messages: [{ role: "user", parts: [{ type: "text", text: "a".repeat(length) }] }] });
check("question capped at 12,000 characters", ask(12_000).success && !ask(12_001).success);

// A regenerate's sources are saved with the answer: the two fields outside the size total are capped.
const chunk = { id: "x", text: "t", source: "scriptures", score: 1, language: "eng" };
const fixed = (field: object) => chatRequestSchema.safeParse({ fixedChunks: [{ ...chunk, ...field }] }).success;
check(
  "source id and verse capped at 500 characters",
  fixed({ id: "a".repeat(500), verse: "1".repeat(500) }) && !fixed({ id: "a".repeat(501) }) && !fixed({ verse: "1".repeat(501) })
);

void (async () => {
  // Write routes: a guest is stopped by the per-IP count even with a fresh cookie.
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "t";
  globalThis.fetch = async (_url, init) => {
    const reply = (command: unknown[]) => {
      if (String(command[0]).toLowerCase() !== "evalsha") return { result: 1 };
      return { result: [JSON.stringify(command).includes("guest-ip") ? -1 : 5, 30] };
    };
    const body = JSON.parse(String(init?.body));
    return Response.json(Array.isArray(body[0]) ? body.map(reply) : reply(body));
  };
  const request = new Request("http://x", { headers: { [CLIENT_IP_HEADER]: "203.0.113.7" } });
  const guest = await limitRoute(request, `guest:${uuid}`, "feedback", { user: 120, guest: 30 });
  const account = await limitRoute(request, "user_1", "feedback", { user: 120, guest: 30 });
  check("guest capped per IP, account not", guest?.status === 429 && account === null);

  const entitlements = await getBillingEntitlements(`guest:${uuid}`);
  check("guest plan", entitlements.plan === "guest" && !entitlements.isPro);
  check("guest quota is small", entitlements.limits.chatRequests === 5);
  check("guest window is 30d", entitlements.limits.window === "30d");

  // The numbers live in code: the env vars that set them before 0.12.189 change nothing.
  process.env.CHAT_RATE_LIMIT_MAX_REQUESTS = process.env.SUBSCRIPTION_PRO_CHAT_RATE_LIMIT = "7";
  process.env.SUBSCRIPTION_RATE_LIMIT_WINDOW = process.env.CHAT_RATE_LIMIT_WINDOW = "1h";
  const free = await getBillingEntitlements("someone", { findByUser: async () => [] } as never, async () => []);
  check(
    "free: 40 chat and 60 searches in 30 days",
    free.limits.chatRequests === 40 && free.limits.searchRequests === 60 && free.limits.window === "30d"
  );

  // The app shows only the clock time of `reset`, so one more than a day away is not sent.
  const refused = async (inMs: number) => {
    const reset = Date.now() + inMs;
    const res = rateLimitedResponse({ success: false, limit: 40, remaining: 0, reset, pending: Promise.resolve() }, free);
    return { reset, body: await res.json(), retryAfter: Number(res.headers.get("Retry-After")) };
  };
  const [soon, far] = await Promise.all([refused(3_600_000), refused(5 * 86_400_000)]);
  check("a reset within a day is sent", soon.body.reset === soon.reset);
  check("a reset days away is null, Retry-After still says it", far.body.reset === null && far.retryAfter > 4 * 86_400);

  // GET /api/auth/handoff with a guest cookie: the proxy moves guest chats only while it is there.
  const stub = (path: string, exports: object) => {
    const id = require.resolve(path);
    require.cache[id] = { id, filename: id, loaded: true, exports } as NodeJS.Module;
  };
  let signedIn: string | null = null;
  stub("@/lib/auth/user", { getUserId: async () => signedIn });
  stub("@/lib/auth/billing-handoff", { redeemHandoff: async (token: string) => (token === "good" ? "user_1" : null) });
  stub("@/lib/auth/clerk-bridge", { sessionForClerkUser: async () => new Headers({ "set-cookie": "session=1" }) });
  const { GET } = await import("@/app/api/auth/handoff/route");
  const open = async (token: string) => (await GET(new Request(`https://chatlds.it/api/auth/handoff?token=${token}`))).headers.getSetCookie();
  check("billing link: signs in and drops the guest cookie", (await open("good")).join() === "session=1,chatlds_guest=; Path=/; Max-Age=0");
  check("a used link leaves it", (await open("used")).length === 0);
  signedIn = "user_2";
  check("so does a browser already signed in", (await open("good")).length === 0);

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
