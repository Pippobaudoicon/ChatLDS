/**
 * Load lds-scraper `export-verses` output into `scripture_books` /
 * `scripture_verses` (migration 0013). Idempotent: every row is an upsert on
 * its primary key, so a re-run after a new export only rewrites changed text.
 *
 *   pnpm run db:load-verses -- <dir>   # dir = lds-scraper data/verses
 *
 * Without <dir> it reads $SCRIPTURE_VERSES_DIR, then ../lds-scraper/data/verses.
 * Writes to $DATABASE_URL: run it against production only with approval.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { scriptureBooks, scriptureVerses } from "@/lib/db/schema";

const BATCH = 500;

interface BookJson {
  book_id: string;
  volume: string;
  ord: number;
  name_eng: string;
  name_ita: string;
  chapters: number;
  abbr_eng: string;
  abbr_ita: string;
  aliases: string[];
}

interface VerseJson {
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

function readJsonl<T>(file: string): T[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

async function main() {
  const dir = path.resolve(
    process.argv[2] ?? process.env.SCRIPTURE_VERSES_DIR ?? path.join(process.cwd(), "..", "lds-scraper", "data", "verses")
  );
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const db = getDb();

  const books = JSON.parse(readFileSync(path.join(dir, "scripture_books.json"), "utf8")) as BookJson[];
  await db
    .insert(scriptureBooks)
    .values(
      books.map((b) => ({
        bookId: b.book_id,
        volume: b.volume,
        ord: b.ord,
        nameEng: b.name_eng,
        nameIta: b.name_ita,
        chapters: b.chapters,
        abbrEng: b.abbr_eng,
        abbrIta: b.abbr_ita,
        aliases: b.aliases,
      }))
    )
    .onConflictDoUpdate({
      target: scriptureBooks.bookId,
      set: {
        volume: sql`excluded.volume`,
        ord: sql`excluded.ord`,
        nameEng: sql`excluded.name_eng`,
        nameIta: sql`excluded.name_ita`,
        chapters: sql`excluded.chapters`,
        abbrEng: sql`excluded.abbr_eng`,
        abbrIta: sql`excluded.abbr_ita`,
        aliases: sql`excluded.aliases`,
      },
    });
  console.log(`scripture_books: ${books.length} rows`);

  for (const language of ["eng", "ita"]) {
    const rows = readJsonl<VerseJson>(path.join(dir, `scripture_verses_${language}.jsonl`));
    for (let i = 0; i < rows.length; i += BATCH) {
      await db
        .insert(scriptureVerses)
        .values(
          rows.slice(i, i + BATCH).map((r) => ({
            language: r.language,
            bookId: r.book_id,
            chapter: r.chapter,
            verse: r.verse,
            text: r.text,
            canonicalKey: r.canonical_key,
            anchor: r.anchor,
            url: r.url,
            ref: r.ref,
            crossRefs: r.cross_refs ?? [],
          }))
        )
        .onConflictDoUpdate({
          target: [scriptureVerses.language, scriptureVerses.bookId, scriptureVerses.chapter, scriptureVerses.verse],
          set: {
            text: sql`excluded.text`,
            canonicalKey: sql`excluded.canonical_key`,
            anchor: sql`excluded.anchor`,
            url: sql`excluded.url`,
            ref: sql`excluded.ref`,
            crossRefs: sql`excluded.cross_refs`,
          },
        });
    }
    console.log(`scripture_verses ${language}: ${rows.length} rows`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
