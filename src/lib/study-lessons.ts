import { and, asc, eq, getTableColumns, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { studyLessons } from "@/lib/db/schema";
import { foldText, parseReferences } from "@/lib/scripture/references";
import { UI_LANGUAGE_BCP47, type LessonLanguage, type ManualWeek, type ScriptureHelps } from "@/lib/types";

const { content: _content, helps: _helps, ...withoutTexts } = getTableColumns(studyLessons);

/** A "Come, Follow Me" week, without the texts of its lesson and Scripture Helps. */
export type Lesson = Omit<typeof studyLessons.$inferSelect, "content" | "helps">;

/** Every week we have in these languages, oldest first. */
export const listLessons = (languages: LessonLanguage[]): Promise<Lesson[]> =>
  getDb().select(withoutTexts).from(studyLessons).where(inArray(studyLessons.language, languages)).orderBy(asc(studyLessons.startDate));

export async function getLessonText({ startDate, language }: Lesson): Promise<string> {
  const [row] = await getDb()
    .select({ content: studyLessons.content })
    .from(studyLessons)
    .where(and(eq(studyLessons.startDate, startDate), eq(studyLessons.language, language)));
  return row.content;
}

/** The Church's "Scripture Helps" page on the week's passage; null for the few weeks without one. */
export async function getLessonHelps({ startDate, language }: Lesson): Promise<ScriptureHelps | null> {
  const [row] = await getDb()
    .select({ helps: studyLessons.helps })
    .from(studyLessons)
    .where(and(eq(studyLessons.startDate, startDate), eq(studyLessons.language, language)));
  return row.helps;
}

/** The year of the lesson's manual, from its address: the 2027 manual starts on 28 December 2026. */
export const manualYear = (lesson: Lesson) => lesson.url.match(/-(\d{4})\//)![1];

const DAY_MS = 86_400_000;
export const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** The Monday of a day's week. Lessons run Monday to Sunday. */
export const mondayOf = (day: string) => addDays(day, -((new Date(day).getUTCDay() + 6) % 7));

/** Today (YYYY-MM-DD) where the user is; UTC when the time zone is missing or unknown. */
export function todayIn(timeZone: string | null, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** "4–10 gennaio 2027", from the Monday: the dates written in the Spanish titles have mistakes ("9 – 1 agosto"). */
const weekDates = ({ startDate, language }: Lesson) =>
  new Intl.DateTimeFormat(UI_LANGUAGE_BCP47[language], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    .formatRange(new Date(startDate), new Date(addDays(startDate, 6)))
    .replace(/\s*–\s*/, "–")
    .replace(/\b0/g, ""); // Italian ranges come as "04–10"

/** The weeks of the manual a day (YYYY-MM-DD) belongs to, from the lessons of one language; undefined when we don't have it. */
export function manualWeeks(lessons: Lesson[], day: string): ManualWeek[] | undefined {
  const current = lessons.find(({ startDate }) => startDate === mondayOf(day));
  if (!current) return undefined;
  return lessons
    .filter((lesson) => manualYear(lesson) === manualYear(current))
    .map((lesson) => ({
      startDate: lesson.startDate,
      dates: weekDates(lesson),
      title: lesson.title.replace(/^[^:]*: /, "").replace(/,$/, ""), // stored as "January 4–10: We Have Come…"
      passage: lesson.passage,
    }));
}

/** The chapters of an English passage as the manual writes it: "Luke 8; 13", "Galatians", "1 and 2 Peter". */
function chaptersOf(passage: string): { bookId: string; chapter?: number }[] {
  let book = "";
  return passage.split(";").flatMap((part) => {
    part = part.trim();
    if (/^\d+(\D+\d+)?$/.test(part)) part = `${book} ${part}`; // "13" after "Luke 8"
    const refs = parseReferences(part);
    if (refs.length) {
      book = part.replace(/[\s\d–,-]+$/, "");
      return refs.flatMap(({ bookId, spans }) => spans.map(({ chapter }) => ({ bookId, chapter })));
    }
    // Whole books: "1–3 John" is 1, 2 and 3 John.
    const [, first, last, name] = part.match(/^(\d)(?:–| and )(\d) (.+)$/) ?? [];
    const books = name ? Array.from({ length: +last - +first + 1 }, (_, i) => `${+first + i} ${name}`) : [part];
    return books.flatMap((title) => parseReferences(`${title} 1`).map(({ bookId }) => ({ bookId })));
  });
}

const YEAR = /\b20\d\d\b/;

/** The books and chapters a text names ("Romans 8", "Ether"), whatever its year. */
export const passageIn = (text: string) => chaptersOf(text.replace(YEAR, ""));

/** Lowercase words with a space around each, to look for whole words. */
const wordsOf = (text: string) => ` ${foldText(text).replace(/[^\p{L}\d]+/gu, " ").trim()} `;

/**
 * The weeks that study a passage ("Romans 8", "Ether"), or whose title or passage has these words
 * ("Easter"). A year in the text keeps that year's manual only.
 */
export function findLessons(text: string, lessons: Lesson[]): string[] {
  const year = text.match(YEAR)?.[0];
  const words = wordsOf(text.replace(YEAR, ""));
  const wanted = passageIn(text);
  const found = lessons.filter((lesson) => {
    if (year && manualYear(lesson) !== year) return false;
    if (!wanted.length) return words.trim() !== "" && wordsOf(`${lesson.title} ${lesson.passage}`).includes(words);
    return (
      lesson.language === "eng" &&
      chaptersOf(lesson.passage).some((c) => wanted.some((w) => w.bookId === c.bookId && (!c.chapter || !w.chapter || c.chapter === w.chapter)))
    );
  });
  return [...new Set(found.map(({ startDate }) => startDate))];
}

/** The read gives up after this long, as the verse preload does (the Neon HTTP driver has no timeout). */
const CALENDAR_TIMEOUT_MS = 1500;

/**
 * Today and the lessons of this week and the next, for the user message: the model can then
 * look up the lesson, its passages and talks in its single tool round. Only the date if the
 * database fails or is slow.
 */
export async function studyCalendar(today: string): Promise<string> {
  const monday = mondayOf(today);
  const load = getDb()
    .select(withoutTexts)
    .from(studyLessons)
    .where(and(eq(studyLessons.language, "eng"), inArray(studyLessons.startDate, [monday, addDays(monday, 7)])))
    .catch((error): Lesson[] => {
      console.warn("[study-lessons] calendar skipped: lessons unavailable", error);
      return [];
    });
  const lessons = await Promise.race([load, new Promise<Lesson[]>((resolve) => setTimeout(resolve, CALENDAR_TIMEOUT_MS, []))]);
  const line = (label: string, startDate: string) => {
    const lesson = lessons.find((row) => row.startDate === startDate);
    return lesson ? [`"Come, Follow Me" ${label}: ${lesson.title} (${lesson.passage}). Manual: ${lesson.manual}. For its lesson, come_follow_me with find "${startDate}".`] : [];
  };
  const weekday = new Date(today).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const year = Number(today.slice(0, 4)); // said outright: in the last days of December the week is already in next year's manual
  return [`Today is ${weekday}, ${today}. "This year" is ${year}, "next year" ${year + 1}.`, ...line("this week", monday), ...line("next week", addDays(monday, 7))].join("\n");
}
