import { getViewer } from "@/lib/auth/guest";
import { badRequestFromZod, feedbackRequestSchema } from "@/lib/api/validation";
import { saveFeedback } from "@/lib/chat/feedback";
import { limitRoute } from "@/lib/chat/rate-limit";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { userId } = await getViewer();
  if (!userId) {
    return new Response("Unauthorized", { status: 401 });
  }
  const limited = await limitRoute(req, userId, "feedback", { user: 120, guest: 30 });
  if (limited) return limited;
  const parsedBody = feedbackRequestSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsedBody.success) {
    return badRequestFromZod(parsedBody.error);
  }

  return saveFeedback(userId, parsedBody.data);
}
