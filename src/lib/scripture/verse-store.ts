import { readFileSync } from "node:fs";
import path from "node:path";
import { and, asc, eq, gte, inArray, lte, or } from "drizzle-orm";
import type { CorpusLanguage } from "@/lib/types";

/** One verse, as exported by lds-scraper `export-verses`. */
export interface VerseRow {
  language: CorpusLanguage;
  bookId: string;
  chapter: number;
  verse: number;
  text: string;
  canonicalKey: string;
  /** Canonical keys the verse's footnotes cite (scripture only, footnote order). */
  crossRefs: string[];
}

/** One chapter span: verses `start`-`end` (inclusive) of a chapter, or the whole chapter. */
export interface VerseSpan {
  bookId: string;
  chapter: number;
  start?: number;
  end?: number;
}

/** Exact verse text by (language, book, chapter, verse range). */
export interface VerseStore {
  /** Verses of each span, in span order (one list per span), read in a single query. */
  getSpans(language: CorpusLanguage, spans: VerseSpan[]): Promise<VerseRow[][]>;
  /** Verses of one chapter in verse order; `start`/`end` bound the range (inclusive). */
  getVerses(language: CorpusLanguage, bookId: string, chapter: number, start?: number, end?: number): Promise<VerseRow[]>;
  /** Verses of `language` rendering any of the canonical (English-numbered) keys, in no particular order. */
  getByCanonicalKeys(language: CorpusLanguage, keys: string[]): Promise<VerseRow[]>;
}

/** Neon `scripture_verses` table (migration 0013). */
export function createDbVerseStore(): VerseStore {
  const table = async () => {
    const [{ getDb }, { scriptureVerses: t }] = await Promise.all([
      import("@/lib/db"),
      import("@/lib/db/schema"),
    ]);
    const columns = {
      language: t.language,
      bookId: t.bookId,
      chapter: t.chapter,
      verse: t.verse,
      text: t.text,
      canonicalKey: t.canonicalKey,
      crossRefs: t.crossRefs,
    };
    return { db: getDb(), t, columns };
  };
  const spanCondition = (t: Awaited<ReturnType<typeof table>>["t"], span: VerseSpan) =>
    and(
      eq(t.bookId, span.bookId),
      eq(t.chapter, span.chapter),
      span.start === undefined ? undefined : gte(t.verse, span.start),
      span.end === undefined ? undefined : lte(t.verse, span.end)
    );
  return {
    async getSpans(language, spans) {
      if (spans.length === 0) return [];
      const { db, t, columns } = await table();
      const rows = (await db
        .select(columns)
        .from(t)
        .where(and(eq(t.language, language), or(...spans.map((span) => spanCondition(t, span)))))
        .orderBy(asc(t.bookId), asc(t.chapter), asc(t.verse))) as VerseRow[];
      return spans.map((span) =>
        rows.filter(
          (row) =>
            row.bookId === span.bookId &&
            row.chapter === span.chapter &&
            (span.start === undefined || row.verse >= span.start) &&
            (span.end === undefined || row.verse <= span.end)
        )
      );
    },
    async getVerses(language, bookId, chapter, start, end) {
      const { db, t, columns } = await table();
      const rows = await db
        .select(columns)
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
    async getByCanonicalKeys(language, keys) {
      if (keys.length === 0) return [];
      const { db, t, columns } = await table();
      const rows = await db
        .select(columns)
        .from(t)
        .where(and(eq(t.language, language), inArray(t.canonicalKey, keys)));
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
  cross_refs?: string[];
}

/**
 * In-memory store over `scripture_verses_{eng,ita}.jsonl` (lds-scraper
 * `data/verses/`). For tests, the offline eval and the loader.
 */
export function createFileVerseStore(dir: string): VerseStore {
  const byChapter = new Map<string, VerseRow[]>();
  const byCanonical = new Map<string, VerseRow[]>();
  const loaded = new Set<CorpusLanguage>();
  const load = (language: CorpusLanguage) => {
    if (loaded.has(language)) return;
    loaded.add(language);
    const file = path.join(dir, `scripture_verses_${language}.jsonl`);
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as JsonlVerse;
      const key = `${row.language}:${row.book_id}:${row.chapter}`;
      const verse: VerseRow = {
        language: row.language,
        bookId: row.book_id,
        chapter: row.chapter,
        verse: row.verse,
        text: row.text,
        canonicalKey: row.canonical_key,
        crossRefs: row.cross_refs ?? [],
      };
      const list = byChapter.get(key) ?? [];
      list.push(verse);
      byChapter.set(key, list);
      if (verse.canonicalKey) {
        const ckey = `${language}:${verse.canonicalKey}`;
        byCanonical.set(ckey, [...(byCanonical.get(ckey) ?? []), verse]);
      }
    }
    for (const list of byChapter.values()) list.sort((a, b) => a.verse - b.verse);
  };
  const getVerses = async (language: CorpusLanguage, bookId: string, chapter: number, start?: number, end?: number) => {
    load(language);
    return (byChapter.get(`${language}:${bookId}:${chapter}`) ?? []).filter(
      (row) => (start === undefined || row.verse >= start) && (end === undefined || row.verse <= end)
    );
  };
  return {
    getVerses,
    async getSpans(language, spans) {
      return Promise.all(spans.map((s) => getVerses(language, s.bookId, s.chapter, s.start, s.end)));
    },
    async getByCanonicalKeys(language, keys) {
      load(language);
      return keys.flatMap((key) => byCanonical.get(`${language}:${key}`) ?? []);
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
