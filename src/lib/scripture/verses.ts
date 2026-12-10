import { tidySourceText } from "@/lib/rag/retriever";
import type { CorpusLanguage, SourceChunk } from "@/lib/types";
import { type ParsedReference, spanLabel, verseUrl } from "./references";
import { VERSE_CHUNK_SUFFIX } from "./verse-chunk";
import type { VerseStore } from "./verse-store";

export { isVerseChunk } from "./verse-chunk";

/** Verses returned for one turn / one call at most (≈ 4 chapters). */
export const MAX_VERSES = 120;

export interface VerseChunkResult {
  /** One chunk per chapter span, in reference order, text = "N verse text" lines. */
  chunks: SourceChunk[];
  verseCount: number;
  /** Spans that were cut (or skipped) at `maxVerses`. */
  truncated: string[];
  /** Spans with no verses in the store (out of range, or the store is empty). */
  missing: string[];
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
  const spans = refs.flatMap((ref) => ref.spans.map((span) => ({ bookId: ref.bookId, span })));
  const rows = await Promise.all(
    spans.map(({ bookId, span }) => store.getVerses(language, bookId, span.chapter, span.start, span.end))
  );
  const result: VerseChunkResult = { chunks: [], verseCount: 0, truncated: [], missing: [] };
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
    const first = verses[0].verse;
    const last = verses[verses.length - 1].verse;
    const id = `scriptures:${language}:${bookId}:${span.chapter}:${first}-${last}${VERSE_CHUNK_SUFFIX}`;
    if (seen.has(id)) return;
    seen.add(id);
    result.verseCount += verses.length;
    const title = spanLabel(bookId, { chapter: span.chapter, start: first, end: last }, language);
    result.chunks.push({
      id,
      text: verses.map((v) => `${v.verse} ${tidySourceText(v.text)}`).join("\n"),
      source: "scriptures",
      score: 1,
      language,
      book: title.slice(0, title.lastIndexOf(" ")),
      chapter: span.chapter,
      verse: `${first}-${last}`,
      title,
      // A whole chapter links to the chapter; verses get the highlight.
      url: span.start === undefined ? verseUrl(bookId, span.chapter, language) : verseUrl(bookId, span.chapter, language, first, last),
      authority: "scripture",
    });
  });
  return result;
}
