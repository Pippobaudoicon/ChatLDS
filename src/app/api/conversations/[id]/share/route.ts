import { getUserId } from "@/lib/auth/user";
import { shareResponse } from "@/lib/chat/share";

export const runtime = "nodejs";

// /api/conversations/[id]/share: see shareResponse. Signed-in owners only: a guest who loses
// the cookie could never close the link.
async function handler(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId();
  if (!userId) return new Response("Unauthorized", { status: 401 });
  return shareResponse(req, userId, (await params).id);
}

export { handler as GET, handler as POST, handler as PUT, handler as DELETE };
