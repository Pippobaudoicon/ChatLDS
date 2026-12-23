/**
 * Exact verse text: verse store, `get_verses`, preload of referenced verses,
 * no truncation of the requested passage on its way to the model, the loader's
 * export checks, and the RAG_VERSE_TABLE switch.
 * Run: `pnpm run test:scripture-verses` — offline, uses the JSONL fixture in
 * scripts/test/fixtures/verses (a slice of lds-scraper `export-verses`).
 */
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { duplicateVerseKeys, readVerseExport } from "../db/scripture-verses-export";
import { buildSystemPrompt, buildUserMessage } from "@/lib/rag/system-prompt";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { createRagTools } from "@/lib/rag/tools";
import { toToolChunk } from "@/lib/rag/tools/shared/chunk-formatting";
import { createRagToolContext } from "@/lib/rag/tools/shared/tool-context";
import { createGetVersesTool } from "@/lib/rag/tools/get-verses/tool";
import { detectVerseReferences, preloadLanguage, preloadReferencedVerses } from "@/lib/scripture/auto-detect";
import { parseReferences } from "@/lib/scripture/references";
import { createFileVerseStore, type VerseRow, type VerseSpan, type VerseStore } from "@/lib/scripture/verse-store";
import { expandScriptureHits, fetchVerseChunks, isVerseChunk, MAX_SPANS } from "@/lib/scripture/verses";
import { fetchCrossRefChunks } from "@/lib/scripture/cross-refs";
import type { SourceChunk } from "@/lib/types";
import { captureConsole } from "./capture-console";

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
const failingStore = (message: string): VerseStore => ({
  getSpans: () => Promise.reject(new Error(message)),
  getVerses: () => Promise.reject(new Error(message)),
  getByCanonicalKeys: () => Promise.reject(new Error(message)),
});
/** A loaded-but-empty (or not yet loaded) table. */
const emptyStore: VerseStore = {
  getSpans: async (_language, spans) => spans.map(() => []),
  getVerses: async () => [],
  getByCanonicalKeys: async () => [],
};
/** Counts store round trips (each one an HTTP query on Neon). */
function countingStore(inner: VerseStore) {
  const calls = { queries: 0, spans: 0 };
  const counted: VerseStore = {
    getSpans: (language, spans: VerseSpan[]) => {
      calls.queries += 1;
      calls.spans += spans.length;
      return inner.getSpans(language, spans);
    },
    getVerses: (...args) => {
      calls.queries += 1;
      calls.spans += 1;
      return inner.getVerses(...args);
    },
    getByCanonicalKeys: (...args) => {
      calls.queries += 1;
      return inner.getByCanonicalKeys(...args);
    },
  };
  return { store: counted, calls };
}
/** Stand-in for lookup_scripture_passage (it needs the vector index). */
const fakeLookup = async (reference: string, language: string) => ({ reference, language, total: 1, chunks: [{ title: "lookup" }] });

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
    check("toToolChunk keeps a verse chunk whole", toToolChunk(long, "k7m").text === long.text);
    const window = { ...long, id: "scriptures:ita:alma:32:21-25:v2" };
    check("toToolChunk still trims vector chunks", toToolChunk(window, "k7m").text.length < long.text.length);
    const message = buildUserMessage("Alma 32:21-43", chunks, { uiLanguage: "ita", codeOf: createSourceCodes() });
    check("preloaded message holds every verse", message.includes(long.text));
    check("preloaded message names the exact verses", message.includes("exact, verse-numbered text"));
    check("plain context has no verse note", !buildUserMessage("x", [{ ...window }], { uiLanguage: "ita", codeOf: createSourceCodes() }).includes("verse-numbered"));
  }

  // ── get_verses tool ───────────────────────────────────────────────────────
  {
    const sourced: string[] = [];
    const context = createRagToolContext({ codeOf: createSourceCodes(), maxChunks: 12, onSources: (c) => sourced.push(...c.map((x) => x.id)) });
    const getVerses = createGetVersesTool({ context, store, lookup: fakeLookup });
    const run = (references: string, language: "ita" | "eng") =>
      getVerses.execute!({ references, language }, TOOL_OPTIONS) as unknown as Promise<Record<string, unknown>>;
    const out = await run("Zac 9:9-11", "ita");
    const chunks = out.chunks as { text: string; code: string; url: string }[];
    check("tool returns the passage", chunks.length === 1 && chunks[0].code === context.codeIfGiven(sourced[0]));
    check("tool text is numbered and whole", JSON.stringify(verseNumbers(chunks[0].text)) === "[9,10,11]");
    check("tool registers the source card", sourced[0] === "scriptures:ita:zech:9:9-11:verses");
    const english = await run("John 3:16", "eng");
    check("language is locked for the turn", english.language === "ita", String(english.language));
    const none = await run("la fede", "ita");
    check("no reference -> answered by the passage lookup", none.total === 1 && typeof none.note === "string", JSON.stringify(none));
    const broken = failingStore("relation does not exist");
    const failing = createGetVersesTool({ context: createRagToolContext({ codeOf: createSourceCodes() }), store: broken, lookup: fakeLookup });
    const { result: downResult, logged: downLogs } = await captureConsole(() =>
      failing.execute!({ references: "Zac 9:9", language: "ita" }, TOOL_OPTIONS)
    );
    const down = downResult as unknown as Record<string, unknown>;
    check(
      "B4: table missing -> logged, then the lookup fallback",
      downLogs.length === 2 &&
        downLogs[0] === "[get_verses] verse store unavailable relation does not exist" &&
        downLogs[1] === "[get_verses] falling back to lookup_scripture_passage",
      JSON.stringify(downLogs)
    );
    // B4: one tool round per turn, so the fallback runs inside get_verses.
    check("B4: table missing -> lookup results, not an error", down.error === undefined && down.total === 1 && (down.chunks as unknown[]).length === 1, JSON.stringify(down));
    const empty = createGetVersesTool({ context: createRagToolContext({ codeOf: createSourceCodes() }), store: emptyStore, lookup: fakeLookup });
    const blank = (await empty.execute!({ references: "Zaccaria 9:9-11", language: "ita" }, TOOL_OPTIONS)) as unknown as Record<string, unknown>;
    check("B4: table empty -> lookup results, not notFound", blank.notFound === undefined && blank.total === 1 && blank.references === "Zaccaria 9:9-11", JSON.stringify(blank));
    const partial = await run("Zaccaria 9:9; Zaccaria 9:80", "ita");
    check("a verse beyond the chapter is still notFound next to found ones", typeof partial.notFound === "string" && (partial.chunks as unknown[]).length === 1, JSON.stringify(partial));
  }
  // S7: the preload already put the verses in the Context.
  {
    const preloaded = (await fetchVerseChunks(parseReferences("Zac 9:9-11"), "ita", store)).chunks;
    const context = createRagToolContext({ codeOf: createSourceCodes(), initialChunks: preloaded });
    const out = (await createGetVersesTool({ context, store, lookup: fakeLookup }).execute!(
      { references: "Zaccaria 9:9-11", language: "ita" },
      TOOL_OPTIONS
    )) as unknown as Record<string, unknown>;
    check("S7: preloaded verses -> note with their citation", out.total === 0 && String(out.note).startsWith(`Already in the Context as [${context.codeIfGiven(preloaded[0].id)}]`), JSON.stringify(out));
  }

  // ── cross-references: only the cited verses, capped ─────────────────────
  {
    const requested = (await fetchVerseChunks(parseReferences("Zaccaria 9:9"), "ita", store)).rows;
    const context = await store.getVerses("ita", "zech", 9, 10, 11);
    const refs = await fetchCrossRefChunks({ primary: requested, secondary: context, language: "ita", store });
    const ids = refs.chunks.map((c) => c.id);
    check("cross-refs: the requested verse's notes first", ids[0] === "scriptures:ita:isa:62:11-11:verses", ids.join(" "));
    check("cross-refs: Zac 9:9 cites Matteo 21:4", ids.includes("scriptures:ita:matt:21:4-4:verses"), ids.join(" "));
    check("cross-refs: context verse notes after", ids.indexOf("scriptures:ita:isa:51:14-14:verses") > ids.indexOf("scriptures:ita:matt:21:4-4:verses"), ids.join(" "));
    check("cross-refs: only cited verses, numbered", refs.chunks.every((c) => isVerseChunk(c) && /^\d+ /.test(c.text)) && refs.verseCount === refs.chunks.reduce((n, c) => n + c.text.split("\n").length, 0));
    check("cross-refs: link labels", refs.links[0]?.startsWith("Zaccaria 9:9 → Isaia 62:11"), refs.links[0]);
    const capped = await fetchCrossRefChunks({ primary: requested, secondary: context, language: "ita", store, maxVerses: 2 });
    check("cross-refs: verse cap", capped.verseCount === 2 && capped.omitted > 0, `${capped.verseCount}/${capped.omitted}`);
    const tight = await fetchCrossRefChunks({ primary: requested, language: "ita", store, maxChars: 1 });
    check("cross-refs: char cap", tight.chunks.length === 0 && tight.omitted > 0);
    const english = await fetchCrossRefChunks({ primary: (await fetchVerseChunks(parseReferences("Zech 9:9"), "eng", store)).rows, language: "eng", store });
    check("cross-refs: resolved in the passage language", english.chunks.every((c) => c.language === "eng") && english.links[0]?.startsWith("Zechariah 9:9"), english.links[0]);
    const self = await fetchCrossRefChunks({ primary: await store.getVerses("ita", "zech", 9), language: "ita", store });
    check("cross-refs: never cite the passage itself", self.chunks.every((c) => !c.id.includes(":zech:9:")));
  }

  // ── semantic hits expand to the exact window ────────────────────────────
  {
    const hit = (id: string, chapter: number, verse: string): SourceChunk => ({
      id, text: "truncated vector text…", source: "scriptures", score: 0.7, language: "ita", chapter, verse, book: "Zaccaria",
    });
    const talk: SourceChunk = { id: "conference:ita:x:1", text: "talk", source: "conference", score: 0.6, language: "ita" };
    const enriched: SourceChunk = {
      ...hit("scriptures:ita:zech:9:9-11:v2", 9, "9-11"),
      summary: "Il re viene umile",
      topics: ["Messia"],
      entities: { people: ["Gesù Cristo"] },
      references: ["matt 21:5"],
      verseNotes: { "9": ["Matteo 21:5"] },
      citedInTalks: { "9": ["Title | Speaker | 2020-04"] },
    };
    const { store: counted, calls } = countingStore(store);
    const [window, wide, other, second] = await expandScriptureHits(
      [enriched, hit("scriptures:ita:zech:9:1-17:v1", 9, "1-17"), talk, hit("scriptures:ita:alma:32:21-23:v2", 32, "21-23")],
      counted
    );
    check("semantic: window -> exact verses", window.id === "scriptures:ita:zech:9:9-11:verses" && JSON.stringify(verseNumbers(window.text)) === "[9,10,11]");
    check("semantic: keeps the hit score", window.score === 0.7);
    check(
      "S2: semantic: keeps summary, topics, entities, references, notes, talks",
      window.summary === enriched.summary &&
        window.topics?.[0] === "Messia" &&
        window.entities?.people?.[0] === "Gesù Cristo" &&
        window.references?.[0] === "matt 21:5" &&
        window.verseNotes?.["9"]?.[0] === "Matteo 21:5" &&
        window.citedInTalks?.["9"]?.length === 1,
      JSON.stringify(window)
    );
    check("semantic: every hit in one store query", calls.queries === 1 && second.id === "scriptures:ita:alma:32:21-23:verses", `${calls.queries} ${second.id}`);
    check("semantic: wide windows and other sources untouched", wide.id.endsWith(":v1") && other === talk);
    const broken = failingStore("down");
    const { result: kept, logged } = await captureConsole(() =>
      expandScriptureHits([hit("scriptures:ita:zech:9:9-11:v2", 9, "9-11")], broken)
    );
    check("semantic: store error keeps the hits", kept[0].id.endsWith(":v2"));
    check(
      "semantic: store error is logged",
      logged.length === 1 && logged[0] === "[scripture] verse store unavailable, keeping vector hits down",
      JSON.stringify(logged)
    );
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
    const broken = failingStore("down");
    const { result: brokenPreload, logged: brokenLogs } = await captureConsole(() =>
      preloadReferencedVerses({ question: "Zac 9:9", history: [], uiLanguage: "ita", store: broken })
    );
    check("preload never throws", brokenPreload.length === 0);
    check(
      "preload store error is logged",
      brokenLogs.length === 1 && brokenLogs[0] === "[verses] preload skipped: verse store unavailable down",
      JSON.stringify(brokenLogs)
    );
    // B3: a store that never answers (Neon HTTP has no timeout) must not hold the turn.
    const hanging: VerseStore = { getSpans: () => new Promise<VerseRow[][]>(() => {}), getVerses: () => new Promise<VerseRow[]>(() => {}), getByCanonicalKeys: async () => [] };
    const startedAt = Date.now();
    const { result: slow, logged: slowLogs } = await captureConsole(() =>
      preloadReferencedVerses({ question: "Zac 9:9", history: [], uiLanguage: "ita", store: hanging, timeoutMs: 50 })
    );
    check("B3: preload gives up on a hanging store", slow.length === 0 && Date.now() - startedAt < 1000, String(Date.now() - startedAt));
    check("B3: hanging store is logged", JSON.stringify(slowLogs) === '["[verses] preload skipped: verse store too slow"]', JSON.stringify(slowLogs));
    check("language: Italian alias, no prose", preloadLanguage("Zac 9:9-11", parseReferences("Zac 9:9-11"), "eng") === "ita");
    check("language: English alias, no prose", preloadLanguage("Zech 9:9-11", parseReferences("Zech 9:9-11"), "ita") === "eng");
    check("language: shared alias -> UI", preloadLanguage("Alma 32:21", parseReferences("Alma 32:21"), "ita") === "ita");
    check(
      "language: English prose wins over a shared alias",
      preloadLanguage("What does Alma 32:21 teach about faith and hope?", parseReferences("Alma 32:21"), "ita") === "eng"
    );
  }

  // ── B3: one message cannot fan out into hundreds of queries ───────────────
  {
    const huge = "Salmi 1:1-150:6; Isaia 1:1-66:24; Alma 1:1-63:17; Genesi 1:1-50:26; DeA 1:1-138:10";
    const { store: counted, calls } = countingStore(store);
    const result = await fetchVerseChunks(parseReferences(huge), "ita", counted);
    check("B3: one store query for the whole message", calls.queries === 1, String(calls.queries));
    check(`B3: at most ${MAX_SPANS} chapter spans read`, calls.spans === MAX_SPANS, String(calls.spans));
    check("B3: the spans past the cap are reported as truncated", result.truncated.length >= 467 - MAX_SPANS, String(result.truncated.length));
    const { store: counted2, calls: calls2 } = countingStore(store);
    await preloadReferencedVerses({ question: huge, history: [], uiLanguage: "ita", store: counted2 });
    check("B3: the preload too", calls2.queries === 1 && calls2.spans <= MAX_SPANS, `${calls2.queries}/${calls2.spans}`);
  }

  // ── B1: the loader refuses a broken export ───────────────────────────────
  {
    const fixtures = path.join(process.cwd(), "scripts/test/fixtures/verses");
    const exportDir = () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "verses-"));
      for (const file of ["scripture_verses_eng.jsonl", "scripture_verses_ita.jsonl"]) copyFileSync(path.join(fixtures, file), path.join(dir, file));
      for (const file of ["scripture_books.json", "scripture_book_names.json"]) copyFileSync(path.join(process.cwd(), "src/lib/scripture", file), path.join(dir, file));
      return dir;
    };
    const ok = readVerseExport(exportDir());
    check("B1: a clean export loads, languages from the file names", [...ok.verses.keys()].join(",") === "eng,ita" && ok.books.length === 88, [...ok.verses.keys()].join(","));
    // OD 2:11 exported twice (the verse and the "closing1" line) was the original bug.
    const od = { language: "eng", book_id: "od", chapter: 2, verse: 11, text: "x", canonical_key: "od:2:11", anchor: "p11", url: "u", ref: "OD 2:11" };
    check("B1: duplicate keys detected", duplicateVerseKeys([od, { ...od, anchor: "closing1" }]).join() === "eng/od 2:11");
    const dup = exportDir();
    writeFileSync(path.join(dup, "scripture_verses_eng.jsonl"), readFileSync(path.join(dup, "scripture_verses_eng.jsonl"), "utf8") + `${JSON.stringify(od)}\n${JSON.stringify({ ...od, anchor: "closing1" })}\n`);
    let refused = "";
    try { readVerseExport(dup); } catch (error) { refused = String(error); }
    check("B1: the loader refuses an export with duplicate keys", refused.includes("duplicate primary keys") && refused.includes("eng/od 2:11"), refused);
    const drift = exportDir();
    const names = JSON.parse(readFileSync(path.join(drift, "scripture_book_names.json"), "utf8"));
    names[0].name = "Changed";
    writeFileSync(path.join(drift, "scripture_book_names.json"), JSON.stringify(names));
    refused = "";
    try { readVerseExport(drift); } catch (error) { refused = String(error); }
    check("the loader refuses book names that differ from the bundled copy", refused.includes("scripture_book_names.json differs"), refused);
  }

  // ── S1 / B4: RAG_VERSE_TABLE switches the whole verse-table path ─────────
  {
    const previous = process.env.RAG_VERSE_TABLE;
    const toolsWith = (value: string | undefined) => {
      if (value === undefined) delete process.env.RAG_VERSE_TABLE;
      else process.env.RAG_VERSE_TABLE = value;
      const tools = createRagTools({ language: "eng", sources: ["scriptures"], topK: 8, codeOf: createSourceCodes() });
      return { tools: Object.keys(tools), prompt: buildSystemPrompt(), lookup: String(tools.lookup_scripture_passage.description) };
    };
    const off = toolsWith(undefined);
    check("flag off (default): no get_verses tool", !off.tools.includes("get_verses") && off.tools.includes("lookup_scripture_passage"), off.tools.join());
    check("flag off: the prompt never names get_verses", !off.prompt.includes("get_verses"));
    check("R1: flag off: lookup promises no exact verses or crossReferences", !/exact|crossReferences/.test(off.lookup), off.lookup);
    const on = toolsWith("true");
    check("flag on: get_verses registered and described", on.tools.includes("get_verses") && on.prompt.includes("- get_verses:"), on.tools.join());
    check("R1: flag on: lookup describes exact verses and crossReferences", on.lookup.includes("exact, verse-numbered text") && on.lookup.includes("crossReferences"), on.lookup);
    if (previous === undefined) delete process.env.RAG_VERSE_TABLE;
    else process.env.RAG_VERSE_TABLE = previous;
  }

  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
}

void main();
