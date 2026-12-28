import { getUserId } from "@/lib/auth/user";
import { sharedChatsResponse } from "@/lib/chat/share";

export const runtime = "nodejs";

// GET /api/conversations/shared — the signed-in user's open links. Each one is closed with
// DELETE /api/conversations/[id]/share, plus `?upTo=<upToMessageId>` unless that is null.
export async function GET(req: Request) {
  const userId = await getUserId();
  if (!userId) return new Response("Unauthorized", { status: 401 });
  return sharedChatsResponse(req, userId);
}
