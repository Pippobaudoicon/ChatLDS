/**
 * Offline estimate of the lookup_scripture_passage payload the model reads,
 * before and after cross-references go through the verse table.
 *
 *   pnpm run eval:verse-tokens -- [lds-scraper dir]   # default: $LDS_SCRAPER_DIR or ../lds-scraper
 *
 * before = the passage's v1 chunks + up to 24 related chunks from the graph
 *          (related_ids, localized like expandRelatedContext), each via toToolChunk;
 * after  = exact verses + the same passage chunks + only the verses the footnotes
 *          cite (fetchCrossRefChunks caps); non-scripture related chunks are the
 *          same on both sides and English-only, so they are left out of both.
 * Tokens ≈ JSON characters / 4. Per-verse notes/talks metadata live only in
 * the vector index and are equal on both sides, so they are not counted.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { toToolChunk } from "@/lib/rag/tools/shared/chunk-formatting";
import { fetchCrossRefChunks, passageContextVerses } from "@/lib/scripture/cross-refs";
import { parseReferences } from "@/lib/scripture/references";
import { createFileVerseStore } from "@/lib/scripture/verse-store";
import { fetchVerseChunks } from "@/lib/scripture/verses";
import type { CorpusLanguage, SourceChunk } from "@/lib/types";

const QUESTIONS: [string, CorpusLanguage][] = [
  ["Zaccaria 9:9-11", "ita"],
  ["Giovanni 3:16", "ita"],
  ["Alma 32:21", "ita"],
  ["Moroni 10:4-5", "ita"],
  ["2 Nefi 2:25", "ita"],
  ["Matthew 5:14-16", "eng"],
  ["Mosiah 3:19", "eng"],
  ["James 1:5-6", "eng"],
];
const RELATED_CONTEXT_CAP = 24;
const codeOf = createSourceCodes();
const tokens = (chunks: SourceChunk[]) => Math.round(JSON.stringify(chunks.map((c) => toToolChunk(c, codeOf(c.id)))).length / 4);
const range = (verse?: string) => {
  const m = /^(\d+)(?:-(\d+))?$/.exec(verse ?? "");
  return m ? [Number(m[1]), Number(m[2] ?? m[1])] : null;
};

async function main() {
  const scraper = path.resolve(process.argv[2] ?? process.env.LDS_SCRAPER_DIR ?? path.join(process.cwd(), "..", "lds-scraper"));
  const store = createFileVerseStore(path.join(scraper, "data", "verses"));

  const byId = new Map<string, SourceChunk>();
  const byChapter = new Map<string, SourceChunk[]>();
  for (const language of ["eng", "ita"] as const) {
    const dir = path.join(scraper, "data", "chunks", "scriptures", language);
    const file = [`scriptures_${language}.enriched.jsonl`, `scriptures_${language}.jsonl`].map((f) => path.join(dir, f)).find(existsSync);
    if (!file) throw new Error(`no v1 chunks in ${dir}`);
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line) as SourceChunk;
      const chunk: SourceChunk = { ...r, source: "scriptures", score: 0, language };
      byId.set(chunk.id, chunk);
      const key = `${language}:${chunk.id.split(":")[2]}:${chunk.chapter}`;
      byChapter.set(key, [...(byChapter.get(key) ?? []), chunk]);
    }
  }
  // v1 related_ids: graph edges from each English chunk (no TG), as ingest builds them.
  const related = new Map<string, string[]>();
  for (const line of readFileSync(path.join(scraper, "graph", "cross_references.jsonl"), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as { from_id: string; to_id?: string };
    if (!e.to_id || e.to_id.includes(":tg:")) continue;
    const ids = related.get(e.from_id) ?? [];
    if (ids.length < 50 && !ids.includes(e.to_id)) ids.push(e.to_id);
    related.set(e.from_id, ids);
  }
  // Italian chunks carry the related_ids of the overlapping English chunks (project-related-ids).
  const relatedOf = (chunk: SourceChunk): string[] => {
    if (chunk.language === "eng") return related.get(chunk.id) ?? [];
    const [a, b] = range(chunk.verse) ?? [0, 0];
    return (byChapter.get(`eng:${chunk.id.split(":")[2]}:${chunk.chapter}`) ?? [])
      .filter((c) => { const r = range(c.verse); return r && r[0] <= b && r[1] >= a; })
      .flatMap((c) => related.get(c.id) ?? []);
  };
  // expandRelatedContext: localize to the passage language, exact id else slug+chapter overlap.
  const resolve = (id: string, language: CorpusLanguage): SourceChunk[] => {
    const local = id.replace(/^scriptures:eng:/, `scriptures:${language}:`);
    if (byId.has(local)) return [byId.get(local)!];
    const p = local.split(":");
    if (p[0] !== "scriptures") return [];
    const [a, b] = range(p[4]) ?? [0, 0];
    return (byChapter.get(`${language}:${p[2]}:${p[3]}`) ?? []).filter((c) => { const r = range(c.verse); return r && r[0] <= b && r[1] >= a; });
  };

  console.log("reference                 before   after   (passage chunks / related before → cited verses after)");
  let sumBefore = 0;
  let sumAfter = 0;
  for (const [reference, language] of QUESTIONS) {
    const refs = parseReferences(reference);
    const passage = refs.flatMap((ref) =>
      [...new Set(ref.spans.map((s) => s.chapter))].flatMap((ch) => byChapter.get(`${language}:${ref.bookId}:${ch}`) ?? [])
    );
    const passageIds = new Set(passage.map((c) => c.id));
    const relatedChunks: SourceChunk[] = [];
    const seen = new Set<string>();
    for (const id of passage.flatMap(relatedOf)) {
      if (relatedChunks.length >= RELATED_CONTEXT_CAP) break;
      for (const c of resolve(id, language)) {
        if (passageIds.has(c.id) || seen.has(c.id) || relatedChunks.length >= RELATED_CONTEXT_CAP) continue;
        seen.add(c.id);
        relatedChunks.push(c);
      }
    }
    const before = tokens([...passage, ...relatedChunks]);

    const verses = await fetchVerseChunks(refs, language, store);
    const cited = await fetchCrossRefChunks({
      primary: verses.rows,
      secondary: await passageContextVerses(passage, verses.rows, store, language),
      language,
      store,
    });
    const after = tokens([...verses.chunks, ...passage, ...cited.chunks]);
    sumBefore += before;
    sumAfter += after;
    console.log(
      `${reference.padEnd(24)} ${String(before).padStart(7)} ${String(after).padStart(7)}   (${passage.length} / ${relatedChunks.length} chunks → ${cited.verseCount} verses, ${cited.omitted} omitted)`
    );
  }
  console.log(`${"total".padEnd(24)} ${String(sumBefore).padStart(7)} ${String(sumAfter).padStart(7)}   (${Math.round((1 - sumAfter / sumBefore) * 100)}% fewer)`);
}

void main();
