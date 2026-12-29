/**
 * "Come, Follow Me": finding the week of a day, a passage or a holiday, and the
 * `come_follow_me` tool on a fake store; the weeks of the home page's tab.
 *
 * Run: `pnpm run test:study-lessons`
 */
import { helpsUrl, loadManual, readManual, summaryOf } from "@/lib/study-lessons-import";
import { createComeFollowMeTool, type LessonStore } from "@/lib/rag/tools/come-follow-me/tool";
import { createRagToolContext } from "@/lib/rag/tools/shared/tool-context";
import { buildUserMessage } from "@/lib/rag/system-prompt";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { findLessons, manualWeeks, mondayOf, todayIn, type Lesson } from "@/lib/study-lessons";
import { passageLabels } from "@/lib/passage-label";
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

// The home page's tab: the weeks of the manual a day belongs to.
const italian = LESSONS.filter(({ language }) => language === "ita");
const weeks2027 = manualWeeks(italian, "2027-09-26")!;
check("a day gives the weeks of its own manual only", weeks2027.length === 7 && weeks2027[0].startDate === "2026-12-28" && manualWeeks(italian, "2026-12-27")!.length === 2);
check(
  "a week has its dates and its title apart",
  JSON.stringify(weeks2027[1]) === '{"startDate":"2027-03-15","dates":"15–21 marzo 2027","title":"Regno","passage":"Matteo 13; Luca 8; 13"}' && weeks2027[3].dates === "2–8 agosto 2027",
  weeks2027
);
check("no manual for the day: undefined", manualWeeks(italian, "2030-01-01") === undefined);
const spanish = (startDate: string, title: string) => manualWeeks([{ ...italian[0], startDate, language: "spa", title }], startDate)![0];
check("the mistakes in the Spanish titles don't show", spanish("2027-08-09", "9 – 1 agosto: “Vence: el mal”,").dates === "9–15 de agosto de 2027" && spanish("2027-08-09", "9 – 1 agosto: “Vence: el mal”,").title === "“Vence: el mal”");
check("a week over two years has both", spanish("2026-12-28", "x: y").dates === "28 de diciembre de 2026–3 de enero de 2027", spanish("2026-12-28", "x: y").dates);
const labels = (passage: string) => [...new Set(passageLabels(passage))].join(" | ");
check("a long passage is cut between books", labels("Matteo 21–23; Marco 11; Giovanni 12") === "Matteo 21–23; Marco 11; Giovanni 12 | Matteo 21–23; Marco 11 +1 | Matteo 21–23 +2", labels("Matteo 21–23; Marco 11; Giovanni 12"));
check('"Luke 8; 13" is one book, "1 John" another', labels("Luke 8; 13; 1 John 2") === "Luke 8; 13; 1 John 2 | Luke 8; 13 +1", labels("Luke 8; 13; 1 John 2"));
for (const [passage, short] of [["Joseph Smith – Matteo 1; Luca 21", "JS–Matteo 1 +1"], ["Joseph Smith—Matthew 1; Luke 21", "JS–Matthew 1 +1"], ["José Smith—Mateo 1; Lucas 21", "JS–Mateo 1 +1"]])
  check(`last resort: ${short}`, passageLabels(passage).at(-1) === short, passageLabels(passage));

const TEXT = "x".repeat(9000);
const HELPS = { title: "Sussidi per le Scritture: Romani 7–16", url: "https://www.churchofjesuschrist.org/study/manual/scripture-helps-new-testament/34-romans-7-16?lang=ita", text: "y".repeat(9000) };
const store: LessonStore = { list: async (languages) => LESSONS.filter((lesson) => languages.includes(lesson.language)), text: async () => TEXT, helps: async () => HELPS };
type Result = { total: number; note?: string; allWeeks?: string[]; chunks: { title: string; text: string; url: string; code: string }[] };
const ask = async (find: string, today = "2026-12-23", language: "eng" | "ita" = "ita", withStore = store, maxChunks?: number, study?: boolean) => {
  const sources: SourceChunk[] = [];
  const context = createRagToolContext({ codeOf: createSourceCodes(), maxChunks, onSources: (chunks) => sources.push(...chunks) });
  const run = createComeFollowMeTool({ context, today, store: withStore }).execute!;
  return { ...((await run({ find, language, study }, {} as never)) as Result), sources };
};

async function main() {
  const sunday = await ask("2026-12-27");
  check("a Sunday belongs to the week it ends", sunday.chunks[0].title === "21–27 dicembre: Sperato (Natale)", sunday.chunks[0].title);
  check("the lesson is whole, citable, and a study manual", sunday.chunks[0].text === TEXT && /^[a-z]\d[a-z]$/.test(sunday.chunks[0].code) && sunday.sources[0].source === "gospel_study" && sunday.sources[0].section!.endsWith("Antico Testamento 2026"));
  const easter = await ask("Easter");
  check("of several weeks, the next one, with the others listed", easter.chunks[0].title.startsWith("22–28 marzo") && easter.allWeeks?.length === 2, easter);
  check("all in the past: the last one", (await ask("Easter", "2027-12-01")).chunks[0].title.startsWith("22–28 marzo"));
  // The home page's questions name the week chosen, with its dates and passage: that week and not today's.
  for (const [words, today] of [["2027-08-09", "2026-12-23"], ["2027-08-15", "2026-12-23"], ["Romans 7", "2026-12-23"], ["2027-08-09", "2027-11-24"], ["Romans 7", "2027-11-24"]]) {
    const chosen = await ask(words, today, "ita", store, undefined, true);
    check(`"${words}" asked on ${today}: the week of 9 August`, chosen.chunks[0].title === "9–15 agosto: Vinci l'alma (Romani 7–16)" && chosen.total === 2, chosen.chunks[0]);
  }
  const year = await ask("2027");
  check("a year gives that manual's schedule and contents page", year.chunks[0].text.split("\n").length === 7 && !year.chunks[0].text.includes("Natale") && year.chunks[0].url.endsWith("/manual/new-testament-2027?lang=ita"), year.chunks[0]);
  const none = await ask("Ether");
  check("a passage out of the schedule: a plain answer, no schedule", none.total === 0 && none.note === "Not studied in 2026 or 2027.", none);
  check("a passage asked for one year: only that year", (await ask("Romans 8 2026")).note === "Not studied in 2026.");
  const words = await ask("Mother's Day");
  check("other words with no week: note and this year's schedule", !!words.note?.startsWith("No week matches") && words.chunks[0].text.includes("Natale"));
  const full = await ask("Romans 8", undefined, "ita", store, 0);
  check("sources full: the lesson is not said to be given", full.total === 0 && !!full.note?.includes("Vinci") && !!full.note.includes("not given"), full);
  const studied = await ask("Romans 8", undefined, "ita", store, undefined, true);
  check(
    "study: the lesson and its Scripture Helps, two whole sources with their own code and official url",
    studied.total === 2 && studied.chunks[0].text === TEXT && studied.chunks[1].text === HELPS.text && studied.chunks[1].title === HELPS.title &&
      studied.chunks[1].url === HELPS.url && studied.chunks[0].url !== HELPS.url && studied.chunks[0].code !== studied.chunks[1].code &&
      studied.sources[1].id === "gospel_study:ita:scripture-helps:2027-08-09",
    studied
  );
  const noHelps: LessonStore = { ...store, helps: async () => null };
  const without = await ask("Easter", undefined, "ita", noHelps, undefined, true);
  check("study, a week with no Scripture Helps: the lesson, and the note says so", without.total === 1 && without.note === "This is the whole lesson. This week has no Scripture Helps.", without);
  const neverRead: LessonStore = { ...store, helps: () => Promise.reject(new Error("read")) };
  for (const study of [undefined, false]) {
    const plain = await ask("Romans 8", undefined, "ita", neverRead, undefined, study);
    check(`study ${study}: the lesson only, and the Scripture Helps are not read`, plain.total === 1 && plain.note === "This is the whole lesson.", plain);
  }
  const oneSlot = await ask("Romans 8", undefined, "ita", store, 1, true);
  check("study, room for one source: the lesson, and the note says the Scripture Helps are not given", oneSlot.chunks[0].text === TEXT && oneSlot.total === 1 && !!oneSlot.note?.includes(`"${HELPS.title}", but its text is not given`), oneSlot);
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
    return `<p class="title-number">${day}–x: “Title”</p><h1>Moses ${page}</h1>${page === 16 ? "" : `<a class="cross-ref" href="/study/manual/scripture-helps-new-testament/${page}-moses?lang=eng&amp;id=p4#p4">Scripture Helps</a>`}<div class="body-block"><p>${body}</p><footer></footer></div><p class="reference">“${day}–x. ‘Title’,” <cite>Wrong name</cite></p>`;
  };
  const helpsPage = (body = "h".repeat(3000)) => `<header><p class="series-title">Scripture Helps</p><h1>Moses</h1></header><div class="body-block"><p class="title-number">Moses 1:1</p><p>${body}</p></div></article>`;
  const written: { query: string; params: unknown[] }[] = [];
  const withChurchSite = async <T>(run: () => Promise<T>, broken: Record<string, Response>, brokenHelps: Record<string, Response>) => {
    const { fetch, setTimeout } = globalThis;
    globalThis.setTimeout = ((run: () => void) => setTimeout(run, 0)) as typeof setTimeout; // no pause between pages
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sql")) {
        written.push(JSON.parse(String(init?.body)));
        return Response.json({ command: "INSERT", rowCount: 0, fields: [], rows: [] });
      }
      const helps = url.match(/^https:\/\/www\.churchofjesuschrist\.org\/study\/manual\/scripture-helps-new-testament\/(\d+)-moses\?lang=eng$/)?.[1];
      if (helps) return brokenHelps[helps] ?? new Response(helpsPage());
      const page = url.match(/2028\/(\d\d)\?/)?.[1];
      if (!page) return new Response(`<title>Manual 2028</title>${pages.map((n) => `<a href="/study/manual/m-2028/${n}?lang=eng">`).join("")}<a href="/study/manual/m-2028/31a?lang=eng">`);
      return broken[page] ?? new Response(lessonPage(Number(page)));
    }) as typeof fetch;
    try {
      return await run();
    } catch (error) {
      return String(error);
    } finally {
      Object.assign(globalThis, { fetch, setTimeout });
    }
  };
  const read = (broken: Record<string, Response> = {}, brokenHelps: Record<string, Response> = {}) => withChurchSite(() => readManual("m-2028", "eng", []), broken, brokenHelps);
  const result = await read({}, { "20": new Response("", { status: 404 }), "21": new Response(helpsPage("short")) });
  if (typeof result === "string") throw new Error(result);
  const manual = result.rows;
  check("a 53-week manual is read whole, with the name of its contents page", manual.length === 53 && manual[0].startDate === "2027-12-27" && manual[52].startDate === "2028-12-25" && manual[0].manual === "Manual 2028", manual);
  check(
    "each lesson has the Scripture Helps it links to",
    manual[0].helps?.title === "Scripture Helps: Moses" && manual[0].helps.text.startsWith("Moses 1:1") && manual[0].helps.url.endsWith("/scripture-helps-new-testament/1-moses?lang=eng"),
    manual[0].helps
  );
  check(
    "Scripture Helps not linked, missing or too short: null and a warning, and the lesson stays",
    manual.filter(({ helps }) => helps === null).map(({ url }) => url.match(/(\d\d)\?/)![1]).join() === "16,20,21" &&
      ["no link", "404", "only"].every((why, i) => result.warnings[i].includes(why)) && result.warnings.length === 3,
    result.warnings
  );
  check("the summary counts them", summaryOf("m-2028", "eng", result).startsWith("m-2028 eng: 53 weeks, 50 with Scripture Helps\n  2028-04-10 without"), summaryOf("m-2028", "eng", result));
  const onlyLink = (href: string) => helpsUrl(`<a href="${href}">`, "ita");
  check(
    "the Scripture Helps link is absolute, and only on the Church's site",
    onlyLink("https://www.churchofjesuschrist.org/study/manual/scripture-helps-new-testament/34-romans-7-16?lang=ita#p1") === HELPS.url &&
      onlyLink("https://example.org/study/manual/scripture-helps-new-testament/34-romans-7-16?lang=ita") === undefined && onlyLink("/study/manual/other/34?lang=ita") === undefined
  );
  process.env.DATABASE_URL = "postgresql://u:p@db.test/db"; // answered by the fake fetch
  const saved = await withChurchSite(() => loadManual("m-2028", "eng"), {}, {});
  check(
    "loading again without Scripture Helps keeps the text we had",
    String(saved).startsWith("m-2028 eng: 53 weeks, 52 with") && written.length === 1 && written[0].query.includes('"helps" = coalesce(excluded.helps, "study_lessons"."helps")') &&
      written[0].params.includes(null) && !written[0].params.includes("null"), // SQL null: a JSON null would win over the old text
    written[0]?.query.slice(-400)
  );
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
