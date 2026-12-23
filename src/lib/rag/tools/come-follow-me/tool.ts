import { tool } from "ai";
import { z } from "zod";
import { addDays, findLessons, getLessonText, listLessons, manualYear, mondayOf, passageIn, type Lesson } from "@/lib/study-lessons";
import type { ChatProgressData, SourceChunk } from "@/lib/types";
import { toToolChunk } from "../shared/chunk-formatting";
import type { RagToolContext } from "../shared/tool-context";

const inputSchema = z.object({
  find: z
    .string()
    .describe(
      'One of: a day of the week wanted, "YYYY-MM-DD", counted from today\'s date in the user message; a book and chapter or a holiday in English, to find its week ("Romans 8", "Easter 2027"; for an event or a parable, the chapter that tells it: "Matthew 5" for the Sermon on the Mount); a year, "2027", for its whole schedule'
    ),
  language: z.enum(["eng", "ita", "spa"]).describe("Language of the user's question; eng for any other language"),
});

/** The two reads, replaced in tests. */
export interface LessonStore {
  list: typeof listLessons;
  text: typeof getLessonText;
}

export interface ComeFollowMeDeps {
  context: RagToolContext;
  /** Today where the user is (YYYY-MM-DD): of several weeks that match, the next one is given. */
  today: string;
  onProgress?: (progress: ChatProgressData) => void;
  store?: LessonStore;
}

const lessonTitle = ({ title, passage }: Lesson) => `${title} (${passage})`;

const chunkOf = ({ language, manual, startDate, url }: Lesson, rest: { id?: string; title: string; text: string }): SourceChunk => ({
  id: `gospel_study:${language}:come-follow-me:${startDate}`,
  source: "gospel_study",
  authority: "study_manual",
  score: 1,
  language,
  section: manual,
  url,
  ...rest,
});

/**
 * `come_follow_me`: the "Come, Follow Me" schedule and lessons, from `study_lessons`.
 * One citable source per call: a whole lesson, or a year's schedule.
 */
export function createComeFollowMeTool({ context, today, onProgress, store = { list: listLessons, text: getLessonText } }: ComeFollowMeDeps) {
  return tool({
    description:
      'The Church\'s "Come, Follow Me" (Italian "Vieni e seguimi", Spanish "Ven, sígueme") schedule and lessons from the official manual. Gives the whole lesson of one week (found by a day, a passage or a holiday), with ideas for home, church and children, or the schedule of a year. Weeks run Monday to Sunday: a Sunday class has the lesson of the week that ends that Sunday. Call it once per week or year you need, together with the other tools.',
    inputSchema,
    execute: async ({ find, language }) => {
      const startedAt = Date.now();
      onProgress?.({ phase: "sources", toolName: "come_follow_me" });
      try {
        const all = await store.list(language === "eng" ? ["eng"] : ["eng", language]);
        const lessons = all.filter((lesson) => lesson.language === language);
        find = find.trim();
        const isYear = /^\d{4}$/.test(find);
        const weeks = isYear ? [] : /^\d{4}-\d{2}-\d{2}$/.test(find) ? [mondayOf(find)] : findLessons(find, all);
        const matches = lessons.filter((lesson) => weeks.includes(lesson.startDate));
        const years = [...new Set(lessons.map(manualYear))];
        const year = isYear ? find : find.match(/\b20\d\d\b/)?.[0];
        const lesson = matches.find((match) => addDays(match.startDate, 6) >= today) ?? matches.at(-1);

        let chunk: SourceChunk | undefined;
        let note: string | undefined;
        if (lesson) {
          chunk = chunkOf(lesson, { title: lessonTitle(lesson), text: await store.text(lesson) });
          note = "This is the whole lesson.";
        } else if (passageIn(find).length && (!year || years.includes(year))) {
          note = `Not studied in ${year ?? years.join(" or ")}.`;
        } else {
          const wanted = year ?? today.slice(0, 4);
          const schedule = lessons.filter((week) => manualYear(week) === wanted);
          if (schedule.length) {
            const [first] = schedule;
            chunk = chunkOf(first, {
              id: `gospel_study:${language}:come-follow-me:${wanted}`,
              title: first.manual,
              text: schedule.map(lessonTitle).join("\n"),
            });
            chunk.url = first.url.replace(/\/\d+\?/, "?"); // the manual's contents page
          }
          if (!isYear) note = `No week matches in ${years.join(", ")}, the only years available. If a schedule is given, look for it there; otherwise say it is in neither year.`;
          else if (!chunk) note = `Only these years are available: ${years.join(", ")}.`;
        }

        const indexed = chunk ? await context.claimChunks([chunk], 0) : [];
        onProgress?.({ phase: "tools", toolName: "come_follow_me", sourceCount: indexed.length, cacheHit: false, elapsedMs: Date.now() - startedAt });
        if (chunk && !indexed.length) {
          const already = context.citationIndexOf(chunk.id);
          note = already ? `Already given as [${already}].` : `Found "${chunk.title}", but its text is not given: the sources are full.`;
        }
        return {
          find,
          total: indexed.length,
          note,
          ...(matches.length > 1 ? { allWeeks: matches.map((match) => `${match.startDate}: ${lessonTitle(match)}`) } : {}),
          chunks: indexed.map(({ chunk, citationIndex }) => toToolChunk(chunk, citationIndex, { fullText: true })),
        };
      } catch (error) {
        console.warn("[come_follow_me] lessons unavailable", error);
        return { find, total: 0, chunks: [], note: "The schedule and lessons are not available right now: say so, and answer the rest from the other sources." };
      }
    },
  });
}
