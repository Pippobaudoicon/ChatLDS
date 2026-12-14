/**
 * Load lds-scraper `export-verses` output into `scripture_books`,
 * `scripture_book_names` and `scripture_verses` (migration 0013).
 *
 *   pnpm run db:load-verses -- <dir>   # dir = lds-scraper data/verses
 *
 * Without <dir> it reads $SCRIPTURE_VERSES_DIR, then ../lds-scraper/data/verses.
 * pnpm forwards the `--` separator to the script, so a leading `--` is skipped.
 * Writes to $DATABASE_URL: run it against production only with approval.
 *
 * The export is validated first (scripture-verses-export.ts: no duplicate keys,
 * book files equal to the bundled copies). Then, for every language that has a
 * scripture_verses_<language>.jsonl file, rows are upserted and the rows the
 * export no longer contains are deleted, so the tables mirror the export exactly.
 * Languages without a file are left untouched. Prints the row counts read back
 * from the database at the end: compare them with the export.
 */
import path from "node:path";
import { and, count, eq, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { scriptureBookNames, scriptureBooks, scriptureVerses } from "@/lib/db/schema";
import { readVerseExport } from "./scripture-verses-export";

const BATCH = 500;

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const dir = path.resolve(
    args[0] ?? process.env.SCRIPTURE_VERSES_DIR ?? path.join(process.cwd(), "..", "lds-scraper", "data", "verses")
  );
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const { books, bookNames, verses } = readVerseExport(dir);
  const db = getDb();

  await db
    .insert(scriptureBooks)
    .values(books.map((b) => ({ bookId: b.book_id, volume: b.volume, ord: b.ord, chapters: b.chapters })))
    .onConflictDoUpdate({
      target: scriptureBooks.bookId,
      set: { volume: sql`excluded.volume`, ord: sql`excluded.ord`, chapters: sql`excluded.chapters` },
    });
  // Names cascade with their book.
  await db.delete(scriptureBooks).where(notInArray(scriptureBooks.bookId, books.map((b) => b.book_id)));

  await db
    .insert(scriptureBookNames)
    .values(
      bookNames.map((n) => ({
        bookId: n.book_id,
        language: n.language,
        name: n.name,
        abbreviations: n.abbreviations,
        aliases: n.aliases,
        strictAliases: n.strict_aliases,
      }))
    )
    .onConflictDoUpdate({
      target: [scriptureBookNames.bookId, scriptureBookNames.language],
      set: {
        name: sql`excluded.name`,
        abbreviations: sql`excluded.abbreviations`,
        aliases: sql`excluded.aliases`,
        strictAliases: sql`excluded.strict_aliases`,
      },
    });
  await db
    .delete(scriptureBookNames)
    .where(
      notInArray(
        sql`${scriptureBookNames.language} || '/' || ${scriptureBookNames.bookId}`,
        bookNames.map((n) => `${n.language}/${n.book_id}`)
      )
    );

  for (const [language, rows] of verses) {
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

    // Delete what the export no longer has (e.g. a verse renumbered or dropped).
    const byBook = new Map<string, number[]>();
    for (const r of rows) byBook.set(r.book_id, [...(byBook.get(r.book_id) ?? []), r.chapter * 1000 + r.verse]);
    await db
      .delete(scriptureVerses)
      .where(and(eq(scriptureVerses.language, language), notInArray(scriptureVerses.bookId, [...byBook.keys()])));
    for (const [bookId, keys] of byBook) {
      await db
        .delete(scriptureVerses)
        .where(
          and(
            eq(scriptureVerses.language, language),
            eq(scriptureVerses.bookId, bookId),
            notInArray(sql`${scriptureVerses.chapter} * 1000 + ${scriptureVerses.verse}`, keys)
          )
        );
    }
  }

  // Counts read back from the database, to compare with the export.
  const [bookCount] = await db.select({ n: count() }).from(scriptureBooks);
  console.log(`scripture_books: ${bookCount.n} rows (export ${books.length})`);
  const nameCounts = await db
    .select({ language: scriptureBookNames.language, n: count() })
    .from(scriptureBookNames)
    .groupBy(scriptureBookNames.language);
  for (const { language, n } of nameCounts) {
    console.log(`scripture_book_names ${language}: ${n} rows (export ${bookNames.filter((b) => b.language === language).length})`);
  }
  const verseCounts = await db
    .select({ language: scriptureVerses.language, n: count() })
    .from(scriptureVerses)
    .groupBy(scriptureVerses.language);
  for (const { language, n } of verseCounts) {
    const exported = verses.get(language)?.length;
    console.log(`scripture_verses ${language}: ${n} rows (export ${exported ?? "not in this export, left as is"})`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
