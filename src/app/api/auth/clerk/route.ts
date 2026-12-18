import { clerkUserId, sessionForClerkUser } from "@/lib/auth/clerk-bridge";

export const runtime = "nodejs";

// POST /api/auth/clerk, with a Clerk bearer token: the updated app calls it once and
// gets its own token in `set-auth-token`, like from any sign-in endpoint. Temporary,
// see clerk-bridge.ts.
export async function POST(req: Request) {
  const userId = await clerkUserId();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const token = (await sessionForClerkUser(userId, req.headers)).get("set-auth-token");
  return new Response(null, { status: 204, headers: { "set-auth-token": token! } });
}
