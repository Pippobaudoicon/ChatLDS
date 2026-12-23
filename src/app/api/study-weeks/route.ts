import { listStudyWeeks } from "@/lib/study-weeks";

export const dynamic = "force-dynamic";

const DAY = 24 * 60 * 60 * 1000;

// Public (no auth): this week and the next four, for the app's study reminder. Seven days back
// covers the current week everywhere, whatever the time zone.
export async function GET() {
  const from = new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10);
  return Response.json(
    { weeks: await listStudyWeeks(from, 6) },
    { headers: { "Cache-Control": "public, max-age=300, s-maxage=300" } }
  );
}
