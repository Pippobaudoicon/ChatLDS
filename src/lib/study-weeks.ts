import { asc, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { studyWeeks } from "@/lib/db/schema";

const content = z.object({
  passage: z.string().trim().min(1).max(200), // "Matthew 1; Luke 1"
  questions: z.array(z.string().trim().min(1).max(300)).min(1).max(7), // Monday's first; fewer than 7 start over
});

export const studyWeekInput = z.object({
  startDate: z.iso.date().refine((day) => new Date(day).getUTCDay() === 1, "A week starts on Monday"),
  eng: content,
  ita: content,
  spa: content,
});
export type StudyWeek = z.infer<typeof studyWeekInput>;

/** The weeks from `from` on (YYYY-MM-DD), or all of them. */
export async function listStudyWeeks(from = "", limit = 1000): Promise<StudyWeek[]> {
  const rows = await getDb()
    .select()
    .from(studyWeeks)
    .where(from ? gte(studyWeeks.startDate, from) : undefined)
    .orderBy(asc(studyWeeks.startDate))
    .limit(limit);
  return rows.map(({ startDate, content }) => ({ startDate, ...content }));
}

export async function saveStudyWeek({ startDate, ...content }: StudyWeek) {
  await getDb()
    .insert(studyWeeks)
    .values({ startDate, content })
    .onConflictDoUpdate({ target: studyWeeks.startDate, set: { content: sql`excluded.content` } });
}
