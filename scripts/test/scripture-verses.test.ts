/**
 * Exact verse text: verse store, `get_verses`, preload of referenced verses,
 * and no truncation of the requested passage on its way to the model.
 * Run: `pnpm run test:scripture-verses` — offline, uses the JSONL fixture in
 * scripts/test/fixtures/verses (a slice of lds-scraper `export-verses`).
 */
import path from "node:path";
import { buildUserMessage } from "@/lib/rag/system-prompt";
import { toToolChunk } from "@/lib/rag/tools/shared/chunk-formatting";
import { createRagToolContext } from "@/lib/rag/tools/shared/tool-context";
import { createGetVersesTool } from "@/lib/rag/tools/get-verses/tool";
import { detectVerseReferences, preloadLanguage, preloadReferencedVerses } from "@/lib/scripture/auto-detect";
import { parseReferences } from "@/lib/scripture/references";
import { createFileVerseStore, type VerseStore } from "@/lib/scripture/verse-store";
import { fetchVerseChunks, isVerseChunk } from "@/lib/scripture/verses";

let failures = 0;
let total = 0;
function check(label: string, cond: boolean, detail = "") {
  total += 1;
  if (!cond) failures += 1;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail && !cond ? `  (${detail})` : ""}`);
}

// Tool execute options are unused by get_verses.
const TOOL_OPTIONS = { toolCallId: "t", messages: [], context: {} } as unknown as Parameters<
  NonNullable<ReturnType<typeof createGetVersesTool>["execute"]>
>[1];
const store = createFileVerseStore(path.join(process.cwd(), "scripts/test/fixtures/verses"));
const verseNumbers = (text: string) => text.split("\n").map((line) => Number(line.split(" ")[0]));

async function main() {
  // ── fetchVerseChunks ─────────────────────────────────────────────────────
  {
    const { chunks, verseCount } = await fetchVerseChunks(parseReferences("Zaccaria 9,9-11"), "ita", store);
    const [chunk] = chunks;
    check("Zaccaria 9,9-11 -> one chunk", chunks.length === 1);
    check("verses 9, 10, 11 numbered", JSON.stringify(verseNumbers(chunk.text)) === "[9,10,11]", chunk.text);
    check("verse 11 is present (the original bug)", /^11 /m.test(chunk.text));
    check("verseCount", verseCount === 3);
    check("id keeps the scripture id shape", chunk.id === "scriptures:ita:zech:9:9-11:verses", chunk.id);
    check("citation url highlights 9-11", chunk.url === "https://www.churchofjesuschrist.org/study/scriptures/ot/zech/9?lang=ita&id=p9-p11#p9", chunk.url);
    check("title", chunk.title === "Zaccaria 9:9-11", chunk.title);
    check("book/chapter/verse metadata", chunk.book === "Zaccaria" && chunk.chapter === 9 && chunk.verse === "9-11");
    check("isVerseChunk", isVerseChunk(chunk));
  }
  {
    const { chunks } = await fetchVerseChunks(parseReferences("Zechariah 9:9"), "eng", store);
    check("English single verse", chunks[0]?.title === "Zechariah 9:9" && chunks[0].url?.endsWith("id=p9#p9") === true, chunks[0]?.url);
    check("English text", /^9 ¶ Rejoice greatly, O daughter of Zion; .* he is just, and having salvation/.test(chunks[0]?.text ?? ""), chunks[0]?.text);
  }
  {
    const { chunks } = await fetchVerseChunks(parseReferences("Alma 32:21,27"), "ita", store);
    check("verse list -> one chunk per listed verse", chunks.map((c) => c.verse).join(",") === "21-21,27-27");
  }
  {
    const { chunks } = await fetchVerseChunks(parseReferences("Alma 32:21-33:5"), "ita", store);
    check("cross-chapter range", chunks.map((c) => `${c.chapter}:${c.verse}`).join(",") === "32:21-43,33:1-5", chunks.map((c) => `${c.chapter}:${c.verse}`).join(","));
  }
  {
    const { chunks } = await fetchVerseChunks(parseReferences("Mosia 2:17; Giacomo 1:5"), "ita", store);
    check("two references", chunks.map((c) => c.title).join(" | ") === "Mosia 2:17 | Giacomo 1:5", chunks.map((c) => c.title).join(" | "));
  }
  {
    const { chunks, missing } = await fetchVerseChunks(parseReferences("Zaccaria 9:80"), "ita", store);
    check("verse beyond the chapter -> missing, no chunk", chunks.length === 0 && missing[0] === "Zaccaria 9:80", missing.join());
  }
  {
    const { chunks, verseCount, truncated } = await fetchVerseChunks(parseReferences("Alma 32-33"), "ita", store, 50);
    check("verse cap", verseCount === 50 && truncated.length === 1, `${verseCount} ${truncated}`);
    check("whole chapter links to the chapter", chunks[0]?.url === "https://www.churchofjesuschrist.org/study/scriptures/bofm/alma/32?lang=ita", chunks[0]?.url);
  }

  // ── no truncation on the way to the model ───────────────────────────────
  {
    const { chunks } = await fetchVerseChunks(parseReferences("Alma 32:21-43"), "ita", store);
    const long = chunks[0];
    check("fixture passage is long", long.text.length > 1200, String(long.text.length));
    check("toToolChunk keeps a verse chunk whole", toToolChunk(long, 1).text === long.text);
    const window = { ...long, id: "scriptures:ita:alma:32:21-25:v2" };
    check("toToolChunk still trims vector chunks", toToolChunk(window, 1).text.length < long.text.length);
    const message = buildUserMessage("Alma 32:21-43", chunks, { uiLanguage: "ita" });
    check("preloaded message holds every verse", message.includes(long.text));
    check("preloaded message names the exact verses", message.includes("exact, verse-numbered text"));
    check("plain context has no verse note", !buildUserMessage("x", [{ ...window }], { uiLanguage: "ita" }).includes("verse-numbered"));
  }

  // ── get_verses tool ───────────────────────────────────────────────────────
  {
    const sourced: string[] = [];
    const context = createRagToolContext({ maxChunks: 12, onSources: (c) => sourced.push(...c.map((x) => x.id)) });
    const getVerses = createGetVersesTool({ context, store });
    const run = (references: string, language: "ita" | "eng") =>
      getVerses.execute!({ references, language }, TOOL_OPTIONS) as unknown as Promise<Record<string, unknown>>;
    const out = await run("Zac 9:9-11", "ita");
    const chunks = out.chunks as { text: string; citationIndex: number; url: string }[];
    check("tool returns the passage", chunks.length === 1 && chunks[0].citationIndex === 1);
    check("tool text is numbered and whole", JSON.stringify(verseNumbers(chunks[0].text)) === "[9,10,11]");
    check("tool registers the source card", sourced[0] === "scriptures:ita:zech:9:9-11:verses");
    const english = await run("John 3:16", "eng");
    check("language is locked for the turn", english.language === "ita", String(english.language));
    const none = await run("la fede", "ita");
    check("no reference -> error pointing to lookup", typeof none.error === "string" && (none.chunks === undefined));
    const broken: VerseStore = { getVerses: () => Promise.reject(new Error("relation does not exist")) };
    const failing = createGetVersesTool({ context: createRagToolContext(), store: broken });
    const down = (await failing.execute!({ references: "Zac 9:9", language: "ita" }, TOOL_OPTIONS)) as unknown as Record<string, unknown>;
    check("store error -> graceful error", typeof down.error === "string");
  }

  // ── preload (route) ──────────────────────────────────────────────────────
  {
    const preloaded = await preloadReferencedVerses({ question: "Spiegami Zaccaria 9:9-11", history: [], uiLanguage: "ita", store });
    check("preload explicit reference", preloaded[0]?.id === "scriptures:ita:zech:9:9-11:verses", preloaded[0]?.id);
    const followUp = await preloadReferencedVerses({
      question: "riportami i versi dal 9 all'11",
      history: ["Di cosa parla Zaccaria 9?"],
      uiLanguage: "ita",
      store,
    });
    check("preload follow-up from the previous user message", followUp[0]?.id === "scriptures:ita:zech:9:9-11:verses", followUp[0]?.id);
    check("chapter-only reference is not preloaded", detectVerseReferences("Riassumi Alma 32", []).length === 0);
    check("topic question is not preloaded", detectVerseReferences("Cosa insegna la Chiesa sulla fede?", ["Alma 32"]).length === 0);
    check("at most 5 references", detectVerseReferences("Gv 1:1; Gv 1:2; Gv 1:3; Gv 1:4; Gv 1:5; Gv 1:6", []).length === 5);
    const broken: VerseStore = { getVerses: () => Promise.reject(new Error("down")) };
    check("preload never throws", (await preloadReferencedVerses({ question: "Zac 9:9", history: [], uiLanguage: "ita", store: broken })).length === 0);
    check("language: Italian alias, no prose", preloadLanguage("Zac 9:9-11", parseReferences("Zac 9:9-11"), "eng") === "ita");
    check("language: English alias, no prose", preloadLanguage("Zech 9:9-11", parseReferences("Zech 9:9-11"), "ita") === "eng");
    check("language: shared alias -> UI", preloadLanguage("Alma 32:21", parseReferences("Alma 32:21"), "ita") === "ita");
    check(
      "language: English prose wins over a shared alias",
      preloadLanguage("What does Alma 32:21 teach about faith and hope?", parseReferences("Alma 32:21"), "ita") === "eng"
    );
  }

  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
}

void main();
