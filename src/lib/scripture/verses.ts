import { tidySourceText } from "@/lib/rag/retriever";
import type { CorpusLanguage, SourceChunk } from "@/lib/types";
import { type ParsedReference, spanLabel, verseUrl } from "./references";
import { isVerseChunk, VERSE_CHUNK_SUFFIX } from "./verse-chunk";
import type { VerseRow, VerseStore } from "./verse-store";

export { isVerseChunk } from "./verse-chunk";

/** Verses returned for one turn / one call at most (≈ 4 chapters). */
export const MAX_VERSES = 120;
/**
 * Chapter spans read per call at most. "Salmi 1:1-150:6" is 150 spans: without
 * this cap one message would read most of a language's verses. Read in one query.
 */
export const MAX_SPANS = 8;

export interface VerseChunkResult {
  /** One chunk per chapter span, in reference order, text = "N verse text" lines. */
  chunks: SourceChunk[];
  verseCount: number;
  /** Spans that were cut (or skipped) at `maxVerses` or past {@link MAX_SPANS}. */
  truncated: string[];
  /** Spans with no verses in the store (out of range, or the store is empty). */
  missing: string[];
  /** The verses in `chunks`, in order (their `crossRefs` feed {@link fetchCrossRefChunks}). */
  rows: VerseRow[];
}

/**
 * One citable chunk with the exact, numbered text of consecutive verses of one
 * chapter. `wholeChapter` links to the chapter instead of highlighting verses.
 */
export function buildVerseChunk(
  language: CorpusLanguage,
  bookId: string,
  chapter: number,
  verses: VerseRow[],
  { wholeChapter = false, score = 1 }: { wholeChapter?: boolean; score?: number } = {}
): SourceChunk {
  const first = verses[0].verse;
  const last = verses[verses.length - 1].verse;
  const title = spanLabel(bookId, { chapter, start: first, end: last }, language);
  return {
    id: `scriptures:${language}:${bookId}:${chapter}:${first}-${last}${VERSE_CHUNK_SUFFIX}`,
    text: verses.map((v) => `${v.verse} ${tidySourceText(v.text)}`).join("\n"),
    source: "scriptures",
    score,
    language,
    book: title.slice(0, title.lastIndexOf(" ")),
    chapter,
    verse: `${first}-${last}`,
    title,
    url: wholeChapter ? verseUrl(bookId, chapter, language) : verseUrl(bookId, chapter, language, first, last),
    authority: "scripture",
  };
}

/**
 * Exact, verse-numbered text of every span of `refs`, as citable scripture
 * chunks. Each chunk's url highlights its verses (`?lang=ita&id=p9-p11#p9`).
 */
export async function fetchVerseChunks(
  refs: ParsedReference[],
  language: CorpusLanguage,
  store: VerseStore,
  maxVerses = MAX_VERSES
): Promise<VerseChunkResult> {
  const all = refs.flatMap((ref) => ref.spans.map((span) => ({ bookId: ref.bookId, span })));
  const spans = all.slice(0, MAX_SPANS);
  const rows = await store.getSpans(
    language,
    spans.map(({ bookId, span }) => ({ bookId, chapter: span.chapter, start: span.start, end: span.end }))
  );
  const result: VerseChunkResult = { chunks: [], verseCount: 0, truncated: [], missing: [], rows: [] };
  const seen = new Set<string>();
  spans.forEach(({ bookId, span }, i) => {
    const label = spanLabel(bookId, span, language);
    if (rows[i].length === 0) {
      result.missing.push(label);
      return;
    }
    const room = maxVerses - result.verseCount;
    if (room <= 0) {
      result.truncated.push(label);
      return;
    }
    const verses = rows[i].slice(0, room);
    if (verses.length < rows[i].length) result.truncated.push(label);
    const chunk = buildVerseChunk(language, bookId, span.chapter, verses, { wholeChapter: span.start === undefined });
    if (seen.has(chunk.id)) return;
    seen.add(chunk.id);
    result.verseCount += verses.length;
    result.rows.push(...verses);
    result.chunks.push(chunk);
  });
  for (const { bookId, span } of all.slice(MAX_SPANS)) result.truncated.push(spanLabel(bookId, span, language));
  return result;
}

/** Scripture search hits spanning at most this many verses are swapped for their exact text. */
export const EXPAND_MAX_VERSES = 8;

/**
 * Replaces the text of each scripture hit (a vector window, verses `a-b`) with
 * the exact, verse-numbered text of that window from the verse table, keeping
 * its rank, score and enrichment (summary, topics, entities, per-verse notes,
 * citing talks, references). Wider windows, hits without a verse range, and
 * verses missing from the store keep the vector chunk. All hits are read in one
 * query. Never throws: on a store error the hits come back unchanged.
 */
export async function expandScriptureHits(
  chunks: SourceChunk[],
  store: VerseStore,
  maxVerses = EXPAND_MAX_VERSES
): Promise<SourceChunk[]> {
  const targets = chunks.flatMap((chunk, index) => {
    if (chunk.source !== "scriptures" || isVerseChunk(chunk) || chunk.chapter === undefined) return [];
    const m = /^(\d+)(?:-(\d+))?$/.exec(chunk.verse ?? "");
    if (!m) return [];
    const start = Number(m[1]);
    const end = Number(m[2] ?? m[1]);
    if (end - start + 1 > maxVerses) return [];
    return [{ index, chunk, span: { bookId: chunk.id.split(":")[2], chapter: chunk.chapter, start, end } }];
  });
  if (targets.length === 0) return chunks;
  try {
    const out = [...chunks];
    // Hits of one search share one language; group anyway so a mixed list stays correct.
    for (const language of new Set(targets.map((t) => t.chunk.language as CorpusLanguage))) {
      const group = targets.filter((t) => t.chunk.language === language);
      const rows = await store.getSpans(language, group.map((t) => t.span));
      group.forEach(({ index, chunk, span }, i) => {
        if (!rows[i].length) return;
        out[index] = { ...chunk, ...buildVerseChunk(language, span.bookId, span.chapter, rows[i], { score: chunk.score }) };
      });
    }
    return out;
  } catch (error) {
    console.warn("[scripture] verse store unavailable, keeping vector hits", error);
    return chunks;
  }
}
