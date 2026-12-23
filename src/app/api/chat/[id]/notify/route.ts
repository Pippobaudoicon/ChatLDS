import { after } from "next/server";
import { badRequestFromZod, notifySchema, uuidSchema } from "@/lib/api/validation";
import { getUserId } from "@/lib/auth/user";
import { setNotifyToken } from "@/lib/chat/turn-store";
import { sendAnswerReady } from "@/lib/push/answer-ready";
import { isPushConfigured } from "@/lib/push/fcm";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

// POST /api/chat/[id]/notify { token }: the Android app went to the background during an
// answer; tell this device when it is ready. Real users only (guests have no app).
export async function POST(req: Request, { params }: Params) {
  const userId = await getUserId();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) return new Response("Not Found", { status: 404 });
  const body = notifySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return badRequestFromZod(body.error);
  if (!isPushConfigured()) return new Response(null, { status: 204 });

  const status = await setNotifyToken(id, userId, body.data.token);
  if (!status) return new Response("Not Found", { status: 404 });
  // It ended just before this request: the turn found no token, so the push is ours to send.
  if (status === "complete") after(sendAnswerReady(body.data.token, id));
  return new Response(null, { status: 204 });
}

// DELETE /api/chat/[id]/notify: the app is back in the foreground.
export async function DELETE(_: Request, { params }: Params) {
  const userId = await getUserId();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success || !(await setNotifyToken(id, userId, null))) {
    return new Response("Not Found", { status: 404 });
  }
  return new Response(null, { status: 204 });
}
