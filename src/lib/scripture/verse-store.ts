import { readFileSync } from "node:fs";
import path from "node:path";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import type { CorpusLanguage } from "@/lib/types";

/** One verse, as exported by lds-scraper `export-verses`. */
export interface VerseRow {
  language: CorpusLanguage;
  bookId: string;
  chapter: number;
  verse: number;
  text: string;
  canonicalKey: string;
}

/** Exact verse text by (language, book, chapter, verse range). */
export interface VerseStore {
  /** Verses of one chapter in verse order; `start`/`end` bound the range (inclusive). */
  getVerses(language: CorpusLanguage, bookId: string, chapter: number, start?: number, end?: number): Promise<VerseRow[]>;
}

/** Neon `scripture_verses` table (migration 0013). */
export function createDbVerseStore(): VerseStore {
  return {
    async getVerses(language, bookId, chapter, start, end) {
      const [{ getDb }, { scriptureVerses: t }] = await Promise.all([
        import("@/lib/db"),
        import("@/lib/db/schema"),
      ]);
      const rows = await getDb()
        .select({
          language: t.language,
          bookId: t.bookId,
          chapter: t.chapter,
          verse: t.verse,
          text: t.text,
          canonicalKey: t.canonicalKey,
        })
        .from(t)
        .where(
          and(
            eq(t.language, language),
            eq(t.bookId, bookId),
            eq(t.chapter, chapter),
            start === undefined ? undefined : gte(t.verse, start),
            end === undefined ? undefined : lte(t.verse, end)
          )
        )
        .orderBy(asc(t.verse));
      return rows as VerseRow[];
    },
  };
}

interface JsonlVerse {
  language: CorpusLanguage;
  book_id: string;
  chapter: number;
  verse: number;
  text: string;
  canonical_key: string;
}

/**
 * In-memory store over `scripture_verses_{eng,ita}.jsonl` (lds-scraper
 * `data/verses/`). For tests, the offline eval and the loader.
 */
export function createFileVerseStore(dir: string): VerseStore {
  const byChapter = new Map<string, VerseRow[]>();
  const loaded = new Set<CorpusLanguage>();
  const load = (language: CorpusLanguage) => {
    if (loaded.has(language)) return;
    loaded.add(language);
    const file = path.join(dir, `scripture_verses_${language}.jsonl`);
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as JsonlVerse;
      const key = `${row.language}:${row.book_id}:${row.chapter}`;
      const list = byChapter.get(key) ?? [];
      list.push({
        language: row.language,
        bookId: row.book_id,
        chapter: row.chapter,
        verse: row.verse,
        text: row.text,
        canonicalKey: row.canonical_key,
      });
      byChapter.set(key, list);
    }
    for (const list of byChapter.values()) list.sort((a, b) => a.verse - b.verse);
  };
  return {
    async getVerses(language, bookId, chapter, start, end) {
      load(language);
      return (byChapter.get(`${language}:${bookId}:${chapter}`) ?? []).filter(
        (row) => (start === undefined || row.verse >= start) && (end === undefined || row.verse <= end)
      );
    },
  };
}

let defaultStore: VerseStore | null = null;

/** `SCRIPTURE_VERSES_DIR` (a JSONL directory) when set, else the Neon tables. */
export function getVerseStore(): VerseStore {
  defaultStore ??= process.env.SCRIPTURE_VERSES_DIR
    ? createFileVerseStore(process.env.SCRIPTURE_VERSES_DIR)
    : createDbVerseStore();
  return defaultStore;
}
