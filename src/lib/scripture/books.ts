import booksJson from "./scripture_books.json";
import namesJson from "./scripture_book_names.json";

/**
 * Scripture book data, shared by the reference parsers and the verse tables.
 *
 * `scripture_books.json` / `scripture_book_names.json` are lds-scraper
 * `export-verses` output (`data/verses/`), copied here unchanged. They are the
 * rows of the `scripture_books` / `scripture_book_names` tables (migration 0013):
 * `pnpm run db:load-verses` refuses to load an export whose two files differ
 * from these copies, so the parser and the tables always hold the same books,
 * names and aliases. Adding a language = more rows in `scripture_book_names`
 * (and here), no code or schema change.
 */

/** One `scripture_books` row: language-independent facts. */
export interface BookRow {
  book_id: string;
  volume: string;
  ord: number;
  chapters: number;
}

/** One `scripture_book_names` row: a book's name, abbreviations and aliases in one language. */
export interface BookNameRow {
  book_id: string;
  language: string;
  name: string;
  /** Official display abbreviations ("Zac."). */
  abbreviations: string[];
  /** Normalized aliases (lowercase, no accents, `. — – - _` -> space), name and abbreviations included. */
  aliases: string[];
  /** Aliases that are ordinary words ("at", "is", "col"): a reference only with chapter:verse. */
  strict_aliases: string[];
}

export const SCRIPTURE_BOOK_LIST = booksJson as BookRow[];
export const BOOK_NAME_ROWS = namesJson as BookNameRow[];
export const BOOK_BY_ID = new Map(SCRIPTURE_BOOK_LIST.map((book) => [book.book_id, book]));
/** Languages with book names, in first-seen order ("eng", "ita", …). */
export const BOOK_LANGUAGES = [...new Set(BOOK_NAME_ROWS.map((row) => row.language))];

const NAME_BY_KEY = new Map(BOOK_NAME_ROWS.map((row) => [`${row.book_id}:${row.language}`, row.name]));

/** The book's display name in `language`; English when that language has no row, else the id. */
export function bookName(bookId: string, language: string): string {
  return NAME_BY_KEY.get(`${bookId}:${language}`) ?? NAME_BY_KEY.get(`${bookId}:eng`) ?? bookId;
}
