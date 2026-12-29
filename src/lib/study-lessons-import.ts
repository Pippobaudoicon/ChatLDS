import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { studyLessons } from "@/lib/db/schema";
import { addDays, listLessons, mondayOf } from "@/lib/study-lessons";
import type { LessonLanguage, ScriptureHelps } from "@/lib/types";

// Reads the "Come, Follow Me" manuals from the Church's site into `study_lessons`: used by
// scripts/db/load-study-lessons.ts and, for next year's manual, by /api/cron/study-lessons.

const SITE = "https://www.churchofjesuschrist.org";
const STUDY = `${SITE}/study`;
/** English first: the other languages take the date of each page from it. */
export const LESSON_LANGUAGES: LessonLanguage[] = ["eng", "ita", "spa"];

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTML to plain text, one line per block. */
const toText = (html: string) =>
  html
    .replace(/<(nav|figcaption|button|svg|noscript)\b[^]*?<\/\1>/g, "")
    .replace(/<div class="(?:eden-video-player__duration-label|card-label)">[^]*?<\/div>/g, "")
    .replace(/\s+/g, " ")
    .replace(/<h2\b[^>]*>/g, "\n\n## ")
    .replace(/<h3\b[^>]*>/g, "\n### ")
    .replace(/<li\b[^>]*>\s*(<p\b[^>]*>)?/g, "\n- ")
    .replace(/<(p|h4|tr|section|figure)\b[^>]*>|<br[^>]*>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) =>
      name ? (ENTITIES[name] ?? all) : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16))
    )
    .replace(/[ \u00a0]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "-")
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function pick(html: string, pattern: RegExp): string {
  const text = toText(html.match(pattern)?.[1] ?? "");
  if (!text) throw new Error(`Not found in the page: ${pattern}`);
  return text;
}

const BODY = /<div class="body-block">([^]*?)(?:<div class="resources">|<footer|<\/article>)/;

/** The address of the "Scripture Helps" page a lesson links to, without the paragraph; only on the Church's site. */
export function helpsUrl(lessonHtml: string, language: LessonLanguage): string | undefined {
  const path = lessonHtml.match(/href="(?:https:\/\/www\.churchofjesuschrist\.org)?(\/study\/manual\/scripture-helps-[\w-]+\/[\w-]+)[?#"]/)?.[1];
  return path && `${SITE}${path}?lang=${language}`;
}

async function readHelps(url: string): Promise<ScriptureHelps> {
  const html = await fetchPage(url);
  const name = pick(html, /<header>\s*<p\b[^>]*>([^]*?)<\/p>/); // "Scripture Helps"; its class is not the same on every page
  const text = pick(html, BODY);
  if (text.length < 3000) throw new Error(`${url}: only ${text.length} characters`);
  return { title: `${name}: ${pick(html, /<h1[^>]*>([^]*?)<\/h1>/)}`, url, text };
}

function parseLesson(html: string) {
  // The dates come from the page's own citation: in the heading some are mistranslated
  // ("Apocalisse 6–12" for 6–12 December, "Juan 11 – 17" for January).
  const dates = pick(html, /<p class="reference"[^>]*>“([^.]+)\./);
  return {
    title: `${dates}: ${pick(html, /<p class="title-number"[^>]*>[^:]*:([^]*?)<\/p>/)}`,
    passage: pick(html, /<h1[^>]*>([^]*?)<\/h1>/),
    content: pick(html, BODY),
  };
}

/** The Monday of "December 28–January 3: ..." in a year's manual: that December is the year before. */
function monday(title: string, year: number): string {
  const day = title.match(/^[A-Z][a-z]+ \d+/)?.[0];
  const start = [year, year - 1].map((y) => new Date(`${day}, ${y} UTC`)).find((date) => date.getUTCDay() === 1);
  if (!start) throw new Error(`No Monday in "${title}"`);
  return start.toISOString().slice(0, 10);
}

/** One page at a time, with a pause. */
async function fetchPage(url: string): Promise<string> {
  await new Promise((resolve) => setTimeout(resolve, 500));
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

const pageOf = (url: string) => url.match(/\/(\d\d)\?/)?.[1];

/** The manuals the Church lists now in a language: this year's and, once it is out, next year's. */
export async function listManuals(language: LessonLanguage): Promise<string[]> {
  const html = await fetchPage(`${STUDY}/come-follow-me?lang=${language}`);
  const manuals = [...new Set(html.match(/come-follow-me-for-home-and-church-[a-z-]+-20\d\d/g))];
  if (!manuals.length) throw new Error(`No manual in the ${language} list`);
  return manuals;
}

/** No more Scripture Helps after this long, so that the cron (300 s) can still write the lessons. */
const HELPS_UNTIL_MS = 200_000;

/**
 * All the lessons of a manual in a language. Any page missing or unlike the others throws.
 * Not so the Scripture Helps: a week can be without, and `warnings` says why.
 */
export async function readManual(manual: string, language: LessonLanguage, english: { url: string; startDate: string }[]) {
  const startedAt = Date.now();
  const contents = await fetchPage(`${STUDY}/manual/${manual}?lang=${language}`);
  const name = pick(contents, /<title>([^]*?)<\/title>/);
  // The weeks are "01", "02"…; the other pages have a letter or a word ("31a", "53-appendix-a").
  const pages = [...new Set([...contents.matchAll(new RegExp(`${manual}/(\\d\\d)[?"]`, "g"))].map(([, page]) => page))];
  const dates = new Map(english.filter(({ url }) => url.includes(`/${manual}/`)).map(({ url, startDate }) => [pageOf(url), startDate]));

  const rows: (typeof studyLessons.$inferInsert)[] = [];
  const helpsUrls: (string | undefined)[] = [];
  for (const page of pages) {
    const url = `${STUDY}/manual/${manual}/${page}?lang=${language}`;
    const html = await fetchPage(url);
    const lesson = parseLesson(html);
    const startDate = language === "eng" ? monday(lesson.title, Number(manual.slice(-4))) : dates.get(page);
    // The same page is the same week in every language.
    if (!startDate || parseInt(lesson.title.replace(/^\D+/, "")) !== Number(startDate.slice(8))) throw new Error(`${url}: "${lesson.title}" is not ${startDate}`);
    if (lesson.content.length < 3000) throw new Error(`${url}: only ${lesson.content.length} characters`); // the shortest so far has 7,174
    rows.push({ startDate, language, manual: name, url, ...lesson });
    helpsUrls.push(helpsUrl(html, language));
  }
  const weeks = rows.map(({ startDate }) => startDate).sort();
  if (weeks.length < 52 || weeks.some((week, i) => i > 0 && week !== addDays(weeks[i - 1], 7))) {
    throw new Error(`${manual} ${language}: ${weeks.length} weeks, or not one after the other`);
  }

  const warnings: string[] = [];
  for (const [i, row] of rows.entries()) {
    const url = helpsUrls[i];
    try {
      if (!url) throw new Error("no link in the lesson");
      if (Date.now() - startedAt > HELPS_UNTIL_MS) throw new Error("no time left to read it");
      row.helps = await readHelps(url);
    } catch (error) {
      row.helps = null;
      warnings.push(`${row.startDate} without Scripture Helps: ${error instanceof Error ? error.message : error}`);
    }
  }
  return { rows, warnings };
}

export const summaryOf = (manual: string, language: LessonLanguage, { rows, warnings }: Awaited<ReturnType<typeof readManual>>) =>
  [`${manual} ${language}: ${rows.length} weeks, ${rows.length - warnings.length} with Scripture Helps`, ...warnings].join("\n  ");

/** Reads a whole manual, then writes it at once: an error leaves the lessons we had. */
export async function loadManual(manual: string, language: LessonLanguage): Promise<string> {
  const read = await readManual(manual, language, language === "eng" ? [] : await listLessons(["eng"]));
  await getDb()
    .insert(studyLessons)
    .values(read.rows)
    .onConflictDoUpdate({
      target: [studyLessons.startDate, studyLessons.language],
      set: {
        manual: sql`excluded.manual`,
        title: sql`excluded.title`,
        passage: sql`excluded.passage`,
        url: sql`excluded.url`,
        content: sql`excluded.content`,
        helps: sql`coalesce(excluded.helps, ${studyLessons.helps})`, // a page that failed today keeps the text we had
      },
    });
  return summaryOf(manual, language, read);
}

/**
 * Loads one listed manual we do not have (under two minutes; the next run takes the next one).
 * `errors` also says when the lessons are about to run out.
 */
export async function loadNewManual(today: string) {
  const errors: string[] = [];
  let loaded: string | undefined;
  const have = await listLessons(LESSON_LANGUAGES);
  for (const language of LESSON_LANGUAGES) {
    try {
      const manual = (await listManuals(language)).find((name) => !have.some((row) => row.language === language && row.url.includes(`/${name}/`)));
      if (!manual) continue;
      loaded = await loadManual(manual, language);
      break;
    } catch (error) {
      errors.push(`${language}: ${error instanceof Error ? error.message : error}`);
    }
  }
  const soon = mondayOf(addDays(today, 14));
  const lessons = loaded ? await listLessons(LESSON_LANGUAGES) : have;
  for (const language of LESSON_LANGUAGES) {
    if (!lessons.some((row) => row.language === language && row.startDate === soon)) errors.push(`${language}: no lesson for the week of ${soon}`);
  }
  return { loaded, errors };
}
