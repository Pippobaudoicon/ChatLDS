/**
 * Guest (signed-out) access: the cookie → guest id boundary and the guest quota.
 *
 * Run: `pnpm run test:guest`
 */
import { guestIdFromCookie, isGuestId } from "@/lib/auth/guest";
import { getBillingEntitlements } from "@/lib/billing/entitlements";
import { userSettingsSchema } from "@/lib/api/validation";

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

void (async () => {
  const entitlements = await getBillingEntitlements(`guest:${uuid}`);
  check("guest plan", entitlements.plan === "guest" && !entitlements.isPro);
  check("guest quota is small", entitlements.limits.chatRequests === 5);
  check("guest window is 30d", entitlements.limits.window === "30d");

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
