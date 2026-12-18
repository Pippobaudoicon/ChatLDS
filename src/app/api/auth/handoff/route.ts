import { redeemHandoff } from "@/lib/auth/billing-handoff";
import { startSession } from "@/lib/auth/server";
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
    for (const cookie of (await startSession(userId, req.headers)).getSetCookie()) {
      headers.append("set-cookie", cookie);
    }
  }
  return new Response(null, { status: 303, headers });
}
