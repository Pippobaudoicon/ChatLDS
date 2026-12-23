/**
 * "Come, Follow Me": finding the week of a day, a passage or a holiday, and the
 * `come_follow_me` tool on a fake store.
 *
 * Run: `pnpm run test:study-lessons`
 */
import { readManual } from "@/lib/study-lessons-import";
import { createComeFollowMeTool, type LessonStore } from "@/lib/rag/tools/come-follow-me/tool";
import { createRagToolContext } from "@/lib/rag/tools/shared/tool-context";
import { buildUserMessage } from "@/lib/rag/system-prompt";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { findLessons, mondayOf, todayIn, type Lesson } from "@/lib/study-lessons";
import type { SourceChunk } from "@/lib/types";
import { captureConsole } from "./capture-console";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
};

const row = (startDate: string, page: string, eng: [string, string], ita: [string, string]): Lesson[] => {
  const [book, libro, year] = page.startsWith("old") ? ["Old", "Antico", 2026] : ["New", "Nuovo", 2027];
  const url = (language: string) => `https://www.churchofjesuschrist.org/study/manual/${page}?lang=${language}`;
  return [
    { startDate, language: "eng", manual: `Come, Follow Me—For Home and Church: ${book} Testament ${year}`, title: eng[0], passage: eng[1], url: url("eng") },
    { startDate, language: "ita", manual: `Vieni e seguimi – Per la casa e la chiesa: ${libro} Testamento ${year}`, title: ita[0], passage: ita[1], url: url("ita") },
  ];
};
const LESSONS = [
  ...row("2026-03-30", "old-testament-2026/14", ["March 30–April 5: Easter 26", "Easter"], ["30 marzo–5 aprile: Pasqua 26", "Pasqua"]),
  ...row("2026-12-21", "old-testament-2026/52", ["December 21–27: Waited", "Christmas"], ["21–27 dicembre: Sperato", "Natale"]),
  ...row("2026-12-28", "new-testament-2027/01", ["December 28–January 3: Be It", "Matthew 1; Luke 1"], ["28 dicembre–3 gennaio: Siami fatto", "Matteo 1; Luca 1"]),
  ...row("2027-03-15", "new-testament-2027/12", ["March 15–21: Kingdom", "Matthew 13; Luke 8; 13"], ["15–21 marzo: Regno", "Matteo 13; Luca 8; 13"]),
  ...row("2027-03-22", "new-testament-2027/14", ["March 22–28: O Grave", "Easter Week"], ["22–28 marzo: O morte", "Settimana di Pasqua"]),
  ...row("2027-08-02", "new-testament-2027/32", ["August 2–8: Power", "Romans 1–6"], ["2–8 agosto: Potere", "Romani 1–6"]),
  ...row("2027-08-09", "new-testament-2027/33", ["August 9–15: Together in Christ", "Romans 7–16"], ["9–15 agosto: Vinci l'alma", "Romani 7–16"]),
  ...row("2027-09-20", "new-testament-2027/39", ["September 20–26: Walk", "Galatians"], ["20–26 settembre: Camminate", "Galati"]),
  ...row("2027-11-22", "new-testament-2027/48", ["November 22–28: Love", "1–3 John; Jude"], ["22–28 novembre: Amore", "1–3 Giovanni; Giuda"]),
];

const find = (text: string) => findLessons(text, LESSONS).join();
for (const [text, want] of [
  ["Romans 8", "2027-08-09"],
  ["Romani 8:28", "2027-08-09"],
  ["Romans 6-7", "2027-08-02,2027-08-09"],
  ["Romans", "2027-08-02,2027-08-09"],
  ["Luke 13", "2027-03-15"],
  ["Galatians 5:22", "2027-09-20"],
  ["2 John 1", "2027-11-22"],
  ["John 3", ""],
  ["Jude 1", "2027-11-22"],
  ["Easter", "2026-03-30,2027-03-22"],
  ["Easter 2027", "2027-03-22"],
  ["Pasqua 2027", "2027-03-22"],
  ["2027", ""],
  ["Alma 32", ""],
  ["1 John", "2027-11-22"],
  ["la prima lettera di Giovanni", ""],
  ["Ether", ""],
  ["Alma", ""],
]) check(`"${text}" -> ${want || "no week"}`, find(text) === want, find(text));

check("a week starts on Monday", mondayOf("2026-12-27") === "2026-12-21" && mondayOf("2026-12-28") === "2026-12-28" && mondayOf("2027-01-03") === "2026-12-28");
const lateEvening = new Date("2026-12-27T23:30:00Z");
check("today is the user's day", todayIn("Europe/Rome", lateEvening) === "2026-12-28" && todayIn("America/Denver", lateEvening) === "2026-12-27");
check("no or unknown time zone: UTC", todayIn(null, lateEvening) === "2026-12-27" && todayIn("Mars/Base", lateEvening) === "2026-12-27");

const TEXT = "x".repeat(9000);
const store: LessonStore = { list: async (languages) => LESSONS.filter((lesson) => languages.includes(lesson.language)), text: async () => TEXT };
type Result = { total: number; note?: string; allWeeks?: string[]; chunks: { title: string; text: string; url: string; code: string }[] };
const ask = async (find: string, today = "2026-12-23", language: "eng" | "ita" = "ita", withStore = store, maxChunks?: number) => {
  const sources: SourceChunk[] = [];
  const context = createRagToolContext({ codeOf: createSourceCodes(), maxChunks, onSources: (chunks) => sources.push(...chunks) });
  const run = createComeFollowMeTool({ context, today, store: withStore }).execute!;
  return { ...((await run({ find, language }, {} as never)) as Result), sources };
};

async function main() {
  const sunday = await ask("2026-12-27");
  check("a Sunday belongs to the week it ends", sunday.chunks[0].title === "21–27 dicembre: Sperato (Natale)", sunday.chunks[0].title);
  check("the lesson is whole, citable, and a study manual", sunday.chunks[0].text === TEXT && /^[a-z]\d[a-z]$/.test(sunday.chunks[0].code) && sunday.sources[0].source === "gospel_study" && sunday.sources[0].section!.endsWith("Antico Testamento 2026"));
  const easter = await ask("Easter");
  check("of several weeks, the next one, with the others listed", easter.chunks[0].title.startsWith("22–28 marzo") && easter.allWeeks?.length === 2, easter);
  check("all in the past: the last one", (await ask("Easter", "2027-12-01")).chunks[0].title.startsWith("22–28 marzo"));
  const year = await ask("2027");
  check("a year gives that manual's schedule and contents page", year.chunks[0].text.split("\n").length === 7 && !year.chunks[0].text.includes("Natale") && year.chunks[0].url.endsWith("/manual/new-testament-2027?lang=ita"), year.chunks[0]);
  const none = await ask("Ether");
  check("a passage out of the schedule: a plain answer, no schedule", none.total === 0 && none.note === "Not studied in 2026 or 2027.", none);
  check("a passage asked for one year: only that year", (await ask("Romans 8 2026")).note === "Not studied in 2026.");
  const words = await ask("Mother's Day");
  check("other words with no week: note and this year's schedule", !!words.note?.startsWith("No week matches") && words.chunks[0].text.includes("Natale"));
  const full = await ask("Romans 8", undefined, "ita", store, 0);
  check("sources full: the lesson is not said to be given", full.total === 0 && !!full.note?.includes("Vinci") && !!full.note.includes("not given"), full);
  const unknown = await ask("2030");
  check("an unknown year says which years there are", unknown.total === 0 && unknown.note === "Only these years are available: 2026, 2027.", unknown);
  const { result: down, logged } = await captureConsole(() =>
    ask("2027", undefined, "ita", { ...store, list: async () => Promise.reject(new Error("down")) })
  );
  check("database down: a note and a log line, not an error", down.total === 0 && !!down.note?.includes("not available") && logged.length === 1);

  // The import, from pages like the Church's: 2028 has 53 Mondays, 27 December 2027 to 25 December 2028.
  const weekStart = (page: number) => new Date(Date.UTC(2027, 11, 27 + (page - 1) * 7));
  const pages = Array.from({ length: 53 }, (_, i) => String(i + 1).padStart(2, "0"));
  const lessonPage = (page: number, body = "x".repeat(4000)) => {
    const day = weekStart(page).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
    return `<p class="title-number">${day}–x: “Title”</p><h1>Moses ${page}</h1><div class="body-block"><p>${body}</p><footer></footer></div><p class="reference">“${day}–x. ‘Title’,” <cite>Wrong name</cite></p>`;
  };
  const read = async (broken: Record<string, Response> = {}) => {
    const { fetch, setTimeout } = globalThis;
    globalThis.setTimeout = ((run: () => void) => setTimeout(run, 0)) as typeof setTimeout; // no pause between pages
    globalThis.fetch = (async (url: string) => {
      const page = url.match(/2028\/(\d\d)\?/)?.[1];
      if (!page) return new Response(`<title>Manual 2028</title>${pages.map((n) => `<a href="/study/manual/m-2028/${n}?lang=eng">`).join("")}<a href="/study/manual/m-2028/31a?lang=eng">`);
      return broken[page] ?? new Response(lessonPage(Number(page)));
    }) as typeof fetch;
    try {
      return await readManual("m-2028", "eng", []);
    } catch (error) {
      return String(error);
    } finally {
      Object.assign(globalThis, { fetch, setTimeout });
    }
  };
  const manual = await read();
  check("a 53-week manual is read whole, with the name of its contents page", typeof manual !== "string" && manual.length === 53 && manual[0].startDate === "2027-12-27" && manual[52].startDate === "2028-12-25" && manual[0].manual === "Manual 2028", manual);
  check("a missing page stops the import", String(await read({ "30": new Response("", { status: 404 }) })).includes("404"));
  check("a page in another format stops it", String(await read({ "30": new Response("<main>New design</main>") })).includes("Not found in the page"));
  check("a page almost empty stops it", String(await read({ "30": new Response(lessonPage(30, "x")) })).includes("only 1 characters"));
  check("a week twice stops it", String(await read({ "30": new Response(lessonPage(29)) })).includes("not one after the other"));

  const message = buildUserMessage("Ciao", [], { uiLanguage: "ita", codeOf: createSourceCodes(), calendar: "Today is Wednesday, 2026-12-23." });
  check("the calendar is in the user message, before the question", message.endsWith("Calendar:\nToday is Wednesday, 2026-12-23.\n\nQuestion:\nCiao"));

  console.log(`\n${total - failures}/${total} passed`);
  if (failures) process.exit(1);
}
void main();
