import { redeemHandoff } from "@/lib/auth/billing-handoff";
import { sessionForClerkUser } from "@/lib/auth/clerk-bridge";
import { GUEST_COOKIE } from "@/lib/auth/guest";
import { getUserId } from "@/lib/auth/user";

export const runtime = "nodejs";

// GET /api/auth/handoff?token=…: the link made by POST /api/billing/handoff. Signs the
// browser in and opens /billing. A browser already signed in keeps its own account, so
// a link can't switch it to someone else's.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const userId = await redeemHandoff(url.searchParams.get("token") ?? "");
  const headers = new Headers({ location: new URL("/billing", url).toString() });
  if (userId && !(await getUserId())) {
    // Released apps still send a Clerk token, so the user may not be here yet. Plain
    // startSession() once the bridge is gone.
    const session = await sessionForClerkUser(userId, req.headers);
    for (const cookie of session?.getSetCookie() ?? []) headers.append("set-cookie", cookie);
    // The proxy moves guest chats after a sign-in made in this browser, not after a link.
    if (session) headers.append("set-cookie", `${GUEST_COOKIE}=; Path=/; Max-Age=0`);
  }
  return new Response(null, { status: 303, headers });
}
