import { clerkUserId, sessionForClerkUser } from "@/lib/auth/clerk-bridge";

export const runtime = "nodejs";

// POST /api/auth/clerk, with a Clerk bearer token: the updated app calls it once and
// gets its own token in `set-auth-token`, like from any sign-in endpoint. Temporary,
// see clerk-bridge.ts.
export async function POST(req: Request) {
  const userId = await clerkUserId();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const session = await sessionForClerkUser(userId, req.headers);
  // Their email has another account here: only signing in to that one helps.
  if (!session) return Response.json({ error: "Sign in again" }, { status: 409 });
  return new Response(null, {
    status: 204,
    headers: { "set-auth-token": session.get("set-auth-token")! },
  });
}
