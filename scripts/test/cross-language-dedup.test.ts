/**
 * Scripture-language guarantees in the topical retrieval path:
 * `filterScripturesByLanguage` (`src/lib/rag/retriever.ts`) and the per-turn
 * scripture-language lock (`createRagToolContext`). Pure and deterministic — no
 * LLM/network.
 *
 * Run: `pnpm run test:cross-language`
 *
 * Scriptures are bilingual, and the semantic fan-out queries them in one language,
 * so a turn never holds an English/Italian pair of the same passage. These asserts
 * pin the guards that keep it that way: the opposite-language scripture is removed,
 * other sources pass through, and the first tool's language choice locks every
 * later tool. Translated documents (Teachings, Topics) keep only their Italian copy.
 * The General Handbook is searched in the question's language (Italian, Spanish), else in English.
 */
import * as retriever from "@/lib/rag/retriever";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { createRagToolContext } from "@/lib/rag/tools/shared/tool-context";
import type { SourceChunk } from "@/lib/types";

const { filterScripturesByLanguage, preferTranslation } = retriever;
let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
};

const chunk = (id: string, language: string, score: number): SourceChunk =>
  ({ id, language, score, source: "scriptures", text: "" }) as SourceChunk;

// Same verse in both languages.
const enExodus = chunk("scriptures:eng:exodus:18:12-21:v1", "eng", 0.75);
const itaExodus = chunk("scriptures:ita:exodus:18:12-21:v1", "ita", 0.73);
const conference = {
  ...chunk("conference:eng:2019:04:agency-and-choice:c1:v1", "eng", 0.8),
  source: "conference" as const,
};

const italianOnly = filterScripturesByLanguage(
  [enExodus, itaExodus, conference],
  "ita"
);
check(
  "Italian prompt removes every English scripture",
  italianOnly.length === 2 &&
    italianOnly.some((item) => item.id === itaExodus.id) &&
    italianOnly.some((item) => item.source === "conference")
);

const englishOnly = filterScripturesByLanguage(
  [enExodus, itaExodus, conference],
  "eng"
);
check(
  "English prompt removes every Italian scripture",
  englishOnly.length === 2 &&
    englishOnly.some((item) => item.id === enExodus.id) &&
    englishOnly.some((item) => item.source === "conference")
);

// Teachings / Proclamation exist partly in Italian: an Italian turn keeps the Italian text
// of a document and drops its English twin, but keeps English-only documents.
const teaching = (id: string, language: string) =>
  ({ ...chunk(id, language, 0.8), source: "gospel_teachings" }) as SourceChunk;
const kept = preferTranslation(
  [
    teaching("gospel_teachings:eng:manual:teachings-brigham-young:chapter-1:c0:v1", "eng"),
    teaching("gospel_teachings:ita:manual:teachings-brigham-young:chapter-1:c1:v1", "ita"),
    teaching("gospel_teachings:eng:manual:teachings-brigham-young:chapter-9:c0:v1", "eng"),
    conference,
  ],
  "ita"
).map((item) => item.id);
check(
  "Italian prompt drops the English twin of a translated document only",
  kept.length === 3 &&
    !kept.includes("gospel_teachings:eng:manual:teachings-brigham-young:chapter-1:c0:v1") &&
    kept.includes("gospel_teachings:eng:manual:teachings-brigham-young:chapter-9:c0:v1")
);

const languageLock = createRagToolContext({ codeOf: createSourceCodes() });
check(
  "first tool locks scripture language for the turn",
  languageLock.resolveScriptureLanguage("ita") === "ita" &&
    languageLock.resolveScriptureLanguage("eng") === "ita"
);

const initialLanguageLock = createRagToolContext({
  codeOf: createSourceCodes(),
  initialChunks: [enExodus],
});
check(
  "preloaded scriptures lock later tools to their language",
  initialLanguageLock.resolveScriptureLanguage("ita") === "eng"
);

// Source-cap sharing: a slower specific lookup and a faster semantic_search in
// the same round split the cap round-robin, lookup first; neither is starved.
async function priorityCheck() {
  const ctx = createRagToolContext({ codeOf: createSourceCodes(), maxChunks: 4 });
  const passage = ["21", "22", "23"].map((v) => chunk(`scriptures:ita:alma:32:${v}:v1`, "ita", 0.9));
  const topical = ["a", "b", "c"].map((id) => ({ ...conference, id: `conference:eng:${id}` }));
  const ids = (claimed: { chunk: SourceChunk }[]) => claimed.map((c) => c.chunk.id.split(":").at(-1) === "v1" ? c.chunk.id.split(":")[4] : c.chunk.id.split(":")[2]).join();
  const [lookupIds, semanticIds] = await Promise.all([
    ctx.trackCall(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return ids(await ctx.claimChunks(passage, 0));
    }),
    ctx.trackCall(async () => ids(await ctx.claimChunks(topical, 2))),
  ]);
  check(
    "parallel calls share the cap: lookup first, semantic_search not starved",
    lookupIds === "21,22" && semanticIds === "a,b",
    `lookup=${lookupIds} semantic=${semanticIds}`
  );
}

// A talk asked for by title comes whole, unless the source cap leaves some of its parts out.
async function cutTalkCheck() {
  for (const name of ["UPSTASH_REDIS_REST_URL", "UPSTASH_KV_REST_API_URL"]) delete process.env[name]; // no cache
  const talk = ["c1", "c2", "c3"].map((c) => ({ ...conference, id: `conference:eng:2019:04:agency:${c}:v1`, title: "Agency" }));
  const path = require.resolve("@/lib/rag/retriever");
  const exports = { ...retriever, retrieveConferenceCandidates: async () => talk.slice(0, 1), fetchConferenceTalkChunks: async () => talk };
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
  const { createSearchConferenceTalksTool } = await import("@/lib/rag/tools/search-conference-talks/tool");
  const ask = async (maxChunks: number, initialChunks: SourceChunk[] = []) => {
    const context = createRagToolContext({ codeOf: createSourceCodes(), maxChunks, initialChunks });
    const input = { query: "Agency", title: "Agency", topK: 10 };
    const out = await createSearchConferenceTalksTool({ language: "eng", context }).execute!(input, { toolCallId: "t", messages: [], context: {} });
    return out as { total: number; completedTalk: boolean; note: string };
  };
  const [whole, partlyGiven, cut] = [await ask(3), await ask(3, talk.slice(0, 1)), await ask(2)];
  check(
    "a talk cut by the source cap is not called complete",
    whole.completedTalk && partlyGiven.completedTalk && cut.total === 2 && !cut.completedTalk && !cut.note.includes("complete"),
    JSON.stringify(cut)
  );
}

// The whole semantic_search tool over a fake Voyage and Qdrant.
async function handbookCheck() {
  for (const name of ["UPSTASH_REDIS_REST_URL", "UPSTASH_KV_REST_API_URL", "RAG_MULTI_QUERY", "RAG_VERSE_TABLE", "RAG_INDEX_LANGUAGE"]) delete process.env[name];
  const { createSemanticSearchTool } = await import("@/lib/rag/tools/semantic-search/tool");
  const book = (language: string, manual: string, page: string, score: number) =>
    ({ id: "", score, payload: { chunk_id: `handbook:${language}:manual:${manual}:${page}:c1:v1`, title: `${language} ${page}`, url: `https://x/${manual}/${page}?lang=${language}` } });
  const english = [
    book("eng", "general-handbook", "26-temple-recommends", 0.9),
    book("eng", "general-handbook", "7", 0.8),
    book("eng", "general-handbook-selections", "26-temple-recommends", 0.7),
    book("eng", "general-handbook-selections", "07-the-bishopric", 0.6),
    book("eng", "leadership-lessons", "lesson-1", 0.5),
  ];
  const translated = (language: string) => [book(language, "general-handbook", "26-temple-recommends", 0.85)];
  const realFetch = globalThis.fetch;
  const ask = async (language: "eng" | "ita" | "spa", originalQuery: string | undefined, loaded: boolean | "error", rerank = false, points = english) => {
    process.env.RAG_RERANK = String(rerank);
    let texts: string[] = [];
    const searches: string[] = [];
    const reranks: string[] = [];
    let translatedLimit = 0;
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      if (url.includes("/embeddings")) {
        texts = body.input;
        return Response.json({ data: texts.map((_, i) => ({ embedding: [i] })) });
      }
      if (url.includes("/rerank")) {
        reranks.push(`${body.query} x${body.documents.length}`);
        return Response.json({ data: body.documents.map((_: string, index: number) => ({ index, relevance_score: 0.5 })) });
      }
      const [source, lang] = body.filter.must.map((m: { match: { value: string } }) => m.match.value);
      searches.push(`${source}/${lang}: ${texts[body.query[0]]}`);
      if (source === "handbook" && lang !== "eng") translatedLimit = body.limit;
      if (loaded === "error" && source === "handbook" && lang !== "eng") return new Response("down", { status: 500 });
      return Response.json({ result: { points: source !== "handbook" ? [] : lang === "eng" ? points : loaded ? translated(lang) : [] } });
    }) as unknown as typeof fetch;
    const semantic = createSemanticSearchTool({
      language: "eng", defaultSources: ["scriptures", "conference", "handbook"], defaultTopK: 10, context: createRagToolContext({ codeOf: createSourceCodes() }),
    });
    const out = (await semantic.execute!({ query: "temple recommend", language, originalQuery }, { toolCallId: "t", messages: [], context: {} })) as { chunks: { id: string; url: string }[] };
    return { ids: out.chunks.map((c) => c.id.split(":").filter((_, i) => i === 1 || i === 3 || i === 4).join("/")), urls: out.chunks.map((c) => c.url), searches: searches.sort(), reranks, translatedLimit };
  };
  const all = english.map(({ payload }) => payload.chunk_id.split(":").filter((_, i) => i === 1 || i === 3 || i === 4).join("/"));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  try {
    for (const [language, words, scriptures] of [["ita", "raccomandazione per il tempio", "ita"], ["spa", "recomendación para el templo", "eng"]] as const) {
      const got = await ask(language, words, true);
      check(
        `${language}: the handbook in that language with the question's words, other sources as before`,
        same(got.searches, ["conference/eng: temple recommend", "handbook/eng: temple recommend", `handbook/${language}: ${words}`, `scriptures/${scriptures}: temple recommend`].sort()),
        got.searches.join(" | ")
      );
      check(
        `${language}: no section twice, English-only manuals still found, link in that language`,
        same(got.ids, [`${language}/general-handbook/26-temple-recommends`, "eng/general-handbook-selections/07-the-bishopric", "eng/leadership-lessons/lesson-1"]) &&
          got.urls[0].endsWith(`?lang=${language}`),
        got.ids.join(" | ")
      );
      check(`${language}: English handbook while the translation is not loaded`, same((await ask(language, words, false)).ids, all));
    }
    const eng = await ask("eng", undefined, true);
    check("eng: same searches and results as before", eng.searches.length === 3 && !eng.searches.some((s) => /handbook\/(ita|spa)/.test(s)) && same(eng.ids, all));
    check("ita without originalQuery: searched with the English query", (await ask("ita", undefined, true)).searches.includes("handbook/ita: temple recommend"));
    const scored = await ask("ita", "raccomandazione", true, true);
    check("rerank scores the translated handbook against the original words", same(scored.reranks.sort(), ["raccomandazione x1", "temple recommend x2"]), scored.reranks.join(" | "));
    check(
      "rerank gets more translated handbook chunks than the results asked for",
      scored.translatedLimit === 50 && (await ask("ita", "raccomandazione", true)).translatedLimit === 10
    );
    check("eng: a single result is not reranked", same((await ask("eng", undefined, true, true, english.slice(0, 1))).reranks, []));
    const realError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => void logged.push(String(args[0]));
    const failed = await ask("ita", "raccomandazione", "error");
    console.error = realError;
    check("ita: the English handbook stays when the search in Italian fails", same(failed.ids, all) && logged.some((l) => l.includes("Handbook search in ita failed")), failed.ids.join(" | "));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// Voyage answers for the translated handbook but not for the other sources (429), or the other way round: vector
// scores (about 0.5) and reranker scores (about 0.9) can't be compared, so the order is the one without rerank.
async function rerankFailureCheck() {
  const point = (id: string, score: number) => ({ id: "", score, payload: { chunk_id: id, title: id } });
  const talks = Array.from({ length: 10 }, (_, i) => point(`conference:eng:2019:04:talk-${i}:c1:v1`, 0.6 - i / 100));
  const chapters = Array.from({ length: 50 }, (_, i) => point(`handbook:ita:manual:general-handbook:${i + 1}-page:c1:v1`, 0.595 - i / 100));
  // An English chapter whose translation is only past topK: without rerank it stays.
  const english = [point("handbook:eng:manual:general-handbook-selections:30-callings:c1:v1", 0.58)];
  const realFetch = globalThis.fetch;
  const realError = console.error;
  const ask = async (language: "eng" | "ita", rerank: boolean, fails?: "talks" | "handbook") => {
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      if (url.includes("/embeddings")) return Response.json({ data: body.input.map(() => ({ embedding: [0] })) });
      if (url.includes("/rerank")) {
        if ((body.query === "domanda" ? "handbook" : "talks") === fails) return new Response("slow down", { status: 429 });
        return Response.json({ data: body.documents.map((_: string, index: number) => ({ index, relevance_score: 0.9 - index / 1000 })) });
      }
      const [source, lang] = body.filter.must.map((m: { match: { value: string } }) => m.match.value);
      const points = source === "conference" ? talks : lang === "ita" ? chapters : english;
      return Response.json({ result: { points: points.slice(0, body.limit) } });
    }) as unknown as typeof fetch;
    const chunks = await retriever.retrieve("question", ["conference", "handbook"], "eng", 10, { rerank, multiQuery: false, diversity: false, original: { language, query: "domanda" } });
    return chunks.map((c) => `${c.id} ${c.score}`).join("\n");
  };
  console.error = () => {};
  try {
    const plain = await ask("ita", false);
    check("ita: one rerank request fails, order as without rerank", plain.includes("selections:30") && (await ask("ita", true, "talks")) === plain && (await ask("ita", true, "handbook")) === plain, plain);
    check("ita: both rerank requests answer, their scores are used", (await ask("ita", true)).includes(" 0.9"));
    check("eng: rerank fails, order as without rerank", (await ask("eng", true, "talks")) === (await ask("eng", false)));
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
  }
}

handbookCheck().then(rerankFailureCheck).then(priorityCheck).then(cutTalkCheck).then(() => {
  const total = 22;
  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
});
