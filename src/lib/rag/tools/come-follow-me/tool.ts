import { tool } from "ai";
import { z } from "zod";
import { addDays, findLessons, getLessonHelps, getLessonText, listLessons, manualYear, mondayOf, passageIn, type Lesson } from "@/lib/study-lessons";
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
  study: z
    .boolean()
    .optional()
    .describe('true to understand, explore or study a week: also gives the Church\'s "Scripture Helps" for its passage (historical and doctrinal background). Leave it out when the user only asks what is studied, or when'),
});

/** The reads, replaced in tests. */
export interface LessonStore {
  list: typeof listLessons;
  text: typeof getLessonText;
  helps: typeof getLessonHelps;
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
 * One citable source per call, a whole lesson or a year's schedule; with `study`, also the
 * lesson's Scripture Helps.
 */
export function createComeFollowMeTool({ context, today, onProgress, store = { list: listLessons, text: getLessonText, helps: getLessonHelps } }: ComeFollowMeDeps) {
  return tool({
    description:
      'The Church\'s "Come, Follow Me" (Italian "Vieni e seguimi", Spanish "Ven, sígueme") schedule and lessons from the official manual. Gives the whole lesson of one week (found by a day, a passage or a holiday), with ideas for home, church and children, or the schedule of a year. Weeks run Monday to Sunday: a Sunday class has the lesson of the week that ends that Sunday. Call it once per week or year you need, together with the other tools.',
    inputSchema,
    execute: async ({ find, language, study }) => {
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
        let helpsChunk: SourceChunk | undefined;
        let note: string | undefined;
        if (lesson) {
          const [text, helps] = await Promise.all([store.text(lesson), study ? store.helps(lesson) : null]);
          chunk = chunkOf(lesson, { title: lessonTitle(lesson), text });
          note = "This is the whole lesson.";
          if (helps) {
            helpsChunk = { ...chunkOf(lesson, { id: `gospel_study:${language}:scripture-helps:${lesson.startDate}`, title: helps.title, text: helps.text }), url: helps.url };
            note = "These are the whole lesson and its Scripture Helps.";
          } else if (study) note += " This week has no Scripture Helps.";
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

        const chunks = [chunk, helpsChunk].filter((found) => found !== undefined);
        const indexed = chunks.length ? await context.claimChunks(chunks, 0) : [];
        onProgress?.({ phase: "tools", toolName: "come_follow_me", sourceCount: indexed.length, cacheHit: false, elapsedMs: Date.now() - startedAt });
        const missing = chunks.filter(({ id }) => !indexed.some((given) => given.chunk.id === id));
        if (missing.length) {
          note = missing
            .map(({ id, title }) => {
              const already = context.codeIfGiven(id);
              return already ? `Already given as [${already}].` : `Found "${title}", but its text is not given: the sources are full.`;
            })
            .join(" ");
        }
        return {
          find,
          total: indexed.length,
          note,
          ...(matches.length > 1 ? { allWeeks: matches.map((match) => `${match.startDate}: ${lessonTitle(match)}`) } : {}),
          chunks: indexed.map(({ chunk, code }) => toToolChunk(chunk, code, { fullText: true })),
        };
      } catch (error) {
        console.warn("[come_follow_me] lessons unavailable", error);
        return { find, total: 0, chunks: [], note: "The schedule and lessons are not available right now: say so, and answer the rest from the other sources." };
      }
    },
  });
}
