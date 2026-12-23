import { todayIn } from "@/lib/study-lessons";
import { loadNewManual } from "@/lib/study-lessons-import";

export const runtime = "nodejs";
export const maxDuration = 300;

// Every Monday from September to January (vercel.json): next year's "Come, Follow Me" manual,
// one language per run, because the languages may not come out together.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await loadNewManual(todayIn(null));
  if (result.errors.length) console.error("[study-lessons]", result);
  return Response.json(result, { status: result.errors.length ? 500 : 200, headers: { "Cache-Control": "private, no-store" } });
}
