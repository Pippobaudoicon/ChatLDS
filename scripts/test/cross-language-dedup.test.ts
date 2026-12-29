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

priorityCheck().then(cutTalkCheck).then(() => {
  const total = 7;
  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
});
