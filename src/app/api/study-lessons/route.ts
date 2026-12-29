import { z } from "zod";
import { listLessons, manualWeeks } from "@/lib/study-lessons";

const query = z.object({
  day: z.iso.date(), // today where the user is: the 2027 manual starts on 28 December 2026
  language: z.enum(["eng", "ita", "spa"]).catch("eng"), // the lessons are in three languages, English for the others
});

// Public (no auth): the weeks of the "Come, Follow Me" manual in use on a day.
export async function GET(req: Request) {
  const params = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!params.success) return Response.json({ error: "day must be YYYY-MM-DD" }, { status: 400 });
  const { day, language } = params.data;
  const weeks = manualWeeks(await listLessons([language]), day);
  if (!weeks) return Response.json({ error: "No manual for this day" }, { status: 404 });
  return Response.json({ weeks }, { headers: { "Cache-Control": "public, max-age=3600, s-maxage=3600" } });
}
