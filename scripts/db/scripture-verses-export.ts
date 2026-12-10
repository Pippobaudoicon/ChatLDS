/**
 * Read and validate an lds-scraper `export-verses` directory before it is loaded
 * (scripts/db/load-scripture-verses.ts). Pure file checks, no database, so the
 * tests can run them on a temporary directory.
 *
 * Refuses (throws) when:
 * - two verse rows share the primary key (language, book_id, chapter, verse):
 *   the database upsert would fail mid-load with "ON CONFLICT DO UPDATE command
 *   cannot affect row a second time", leaving a half-loaded language;
 * - a verse row's language differs from its file name;
 * - scripture_books.json / scripture_book_names.json differ from the copies
 *   bundled with the app (src/lib/scripture/): the parser reads the bundled copy,
 *   get_verses reads the table, and they must name books identically.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { BOOK_NAME_ROWS, SCRIPTURE_BOOK_LIST, type BookNameRow, type BookRow } from "@/lib/scripture/books";

export interface VerseJson {
  language: string;
  book_id: string;
  chapter: number;
  verse: number;
  text: string;
  canonical_key: string;
  anchor: string;
  url: string;
  ref: string;
  cross_refs?: string[];
}

export interface VerseExport {
  books: BookRow[];
  bookNames: BookNameRow[];
  /** language → verse rows, one per scripture_verses_<language>.jsonl file. */
  verses: Map<string, VerseJson[]>;
}

const VERSE_FILE = /^scripture_verses_([a-z]{2,8})\.jsonl$/;

function readJsonl<T>(file: string): T[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

/** Primary keys that occur more than once, as "language/book chapter:verse". */
export function duplicateVerseKeys(rows: VerseJson[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const r of rows) {
    const key = `${r.language}/${r.book_id} ${r.chapter}:${r.verse}`;
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return [...duplicates];
}

// Key order inside each row does not matter; array order does.
const canonical = (rows: unknown[]) =>
  JSON.stringify(rows, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value
  );

export function readVerseExport(
  dir: string,
  bundled: { books: BookRow[]; bookNames: BookNameRow[] } = { books: SCRIPTURE_BOOK_LIST, bookNames: BOOK_NAME_ROWS }
): VerseExport {
  const readJson = <T>(name: string): T => {
    const file = path.join(dir, name);
    if (!existsSync(file)) throw new Error(`${file} is missing: re-run lds-scraper export-verses`);
    return JSON.parse(readFileSync(file, "utf8")) as T;
  };
  const books = readJson<BookRow[]>("scripture_books.json");
  const bookNames = readJson<BookNameRow[]>("scripture_book_names.json");
  for (const [name, rows, copy] of [
    ["scripture_books.json", books, bundled.books],
    ["scripture_book_names.json", bookNames, bundled.bookNames],
  ] as const) {
    if (canonical(rows) !== canonical(copy)) {
      throw new Error(
        `${name} differs from src/lib/scripture/${name}: copy the new export into src/lib/scripture/ ` +
          "and ship it with the app before loading, so the parser and the tables name books the same way"
      );
    }
  }

  const verses = new Map<string, VerseJson[]>();
  for (const file of readdirSync(dir).sort()) {
    const language = VERSE_FILE.exec(file)?.[1];
    if (!language) continue;
    const rows = readJsonl<VerseJson>(path.join(dir, file));
    const foreign = rows.find((r) => r.language !== language);
    if (foreign) throw new Error(`${file}: row ${foreign.book_id} ${foreign.chapter}:${foreign.verse} has language "${foreign.language}"`);
    const duplicates = duplicateVerseKeys(rows);
    if (duplicates.length) {
      throw new Error(`${file}: ${duplicates.length} duplicate primary keys (${duplicates.slice(0, 5).join(", ")}): fix the export`);
    }
    verses.set(language, rows);
  }
  if (!verses.size) throw new Error(`${dir} has no scripture_verses_<language>.jsonl files`);
  return { books, bookNames, verses };
}
