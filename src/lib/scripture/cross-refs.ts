import type { CorpusLanguage, SourceChunk } from "@/lib/types";
import { spanLabel } from "./references";
import type { VerseRow, VerseStore } from "./verse-store";
import { buildVerseChunk } from "./verses";

/** Cited verses attached to one passage lookup at most. */
export const CROSS_REF_MAX_VERSES = 16;
/** ...and their total verse text, in characters (≈ 1k tokens). */
export const CROSS_REF_MAX_CHARS = 4000;

export interface CrossRefResult {
  /** Exact text of the cited verses, one chunk per run of consecutive verses. */
  chunks: SourceChunk[];
  /** "Zaccaria 9:9 → Matteo 21:5, Giovanni 12:15": which verse cites what (included targets only). */
  links: string[];
  verseCount: number;
  /** Cited verses left out by the caps. */
  omitted: number;
}

interface Candidate {
  key: string;
  from: VerseRow;
}

/** Footnote targets in priority order: tier by tier, round-robin over each tier's verses, deduplicated. */
function candidates(tiers: VerseRow[][], exclude: Set<string>): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set(exclude);
  for (const tier of tiers) {
    const depth = Math.max(0, ...tier.map((v) => v.crossRefs.length));
    for (let i = 0; i < depth; i++) {
      for (const from of tier) {
        const key = from.crossRefs[i];
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ key, from });
      }
    }
  }
  return out;
}

const verseLabel = (row: VerseRow, language: CorpusLanguage) =>
  spanLabel(row.bookId, { chapter: row.chapter, start: row.verse, end: row.verse }, language);

/**
 * The verses cited by the footnotes of `primary` (the requested verses) and then
 * of `secondary` (the rest of the passage), resolved in `language` through their
 * canonical keys, capped at `maxVerses` / `maxChars`. The passage's own verses
 * are never cited back.
 */
export async function fetchCrossRefChunks({
  primary,
  secondary = [],
  language,
  store,
  maxVerses = CROSS_REF_MAX_VERSES,
  maxChars = CROSS_REF_MAX_CHARS,
}: {
  primary: VerseRow[];
  secondary?: VerseRow[];
  language: CorpusLanguage;
  store: VerseStore;
  maxVerses?: number;
  maxChars?: number;
}): Promise<CrossRefResult> {
  const own = new Set([...primary, ...secondary].map((v) => v.canonicalKey).filter(Boolean));
  const all = candidates([primary, secondary], own);
  // Fetch a margin over the cap: some targets have no verse in `language`.
  const fetched = all.slice(0, maxVerses * 2);
  const rows = await store.getByCanonicalKeys(language, fetched.map((c) => c.key));
  const byKey = new Map<string, VerseRow[]>();
  for (const row of rows) byKey.set(row.canonicalKey, [...(byKey.get(row.canonicalKey) ?? []), row]);

  const selected: VerseRow[] = [];
  const targetsOf = new Map<VerseRow, VerseRow[]>();
  let chars = 0;
  let omitted = all.length - fetched.length;
  for (const { key, from } of fetched) {
    const found = (byKey.get(key) ?? []).filter((row) => !selected.includes(row));
    if (found.length === 0) continue;
    const size = found.reduce((sum, row) => sum + row.text.length, 0);
    if (selected.length + found.length > maxVerses || chars + size > maxChars) {
      omitted += 1;
      continue;
    }
    chars += size;
    selected.push(...found);
    targetsOf.set(from, [...(targetsOf.get(from) ?? []), ...found]);
  }

  // Group by chapter (first-cited order), split into runs of consecutive verses.
  const groups = new Map<string, VerseRow[]>();
  for (const row of selected) {
    const key = `${row.bookId}:${row.chapter}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const chunks: SourceChunk[] = [];
  for (const verses of groups.values()) {
    verses.sort((a, b) => a.verse - b.verse);
    let run: VerseRow[] = [];
    for (const row of verses) {
      if (run.length && row.verse !== run[run.length - 1].verse + 1) {
        chunks.push(buildVerseChunk(language, run[0].bookId, run[0].chapter, run, { score: 0.5 }));
        run = [];
      }
      run.push(row);
    }
    if (run.length) chunks.push(buildVerseChunk(language, run[0].bookId, run[0].chapter, run, { score: 0.5 }));
  }

  const links = [...targetsOf].map(
    ([from, targets]) =>
      `${verseLabel(from, language)} → ${targets.map((t) => verseLabel(t, language)).join(", ")}`
  );
  return { chunks, links, verseCount: selected.length, omitted };
}

/**
 * Verses of the structured passage chunks around the requested verses (same
 * book and chapter, outside the request): their footnotes come second.
 */
export async function passageContextVerses(
  passage: SourceChunk[],
  requested: VerseRow[],
  store: VerseStore,
  language: CorpusLanguage
): Promise<VerseRow[]> {
  const own = new Set(requested.map((v) => `${v.bookId}:${v.chapter}:${v.verse}`));
  const chapters = new Set(requested.map((v) => `${v.bookId}:${v.chapter}`));
  const windows = passage.flatMap((chunk) => {
    const bookId = chunk.id.split(":")[2];
    const m = /^(\d+)(?:-(\d+))?$/.exec(chunk.verse ?? "");
    if (!m || chunk.chapter === undefined || !chapters.has(`${bookId}:${chunk.chapter}`)) return [];
    return [{ bookId, chapter: chunk.chapter, start: Number(m[1]), end: Number(m[2] ?? m[1]) }];
  });
  const rows = await Promise.all(
    windows.slice(0, 4).map((w) => store.getVerses(language, w.bookId, w.chapter, w.start, w.end))
  );
  const out: VerseRow[] = [];
  for (const row of rows.flat()) {
    const key = `${row.bookId}:${row.chapter}:${row.verse}`;
    if (own.has(key)) continue;
    own.add(key);
    out.push(row);
  }
  return out;
}
