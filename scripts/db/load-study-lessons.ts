/**
 * Load the "Come, Follow Me" manuals the Church's site lists now (this year's and next year's)
 * into `study_lessons`, in English, Italian and Spanish:
 *
 *   pnpm run db:load-lessons -- ep-frosty-hill-avoq9jg8-pooler
 *
 * The argument is the database host it may write to, up to the first dot: with any other DATABASE_URL it stops.
 * With --dry-run in place of the host it only reads the Church's pages, prints what it found, and never
 * opens the database.
 *
 * Under two minutes per manual and language. It rewrites the lessons already there, so it also
 * picks up corrections; new manuals come by themselves with /api/cron/study-lessons.
 */
import { LESSON_LANGUAGES, listManuals, loadManual, readManual, summaryOf } from "@/lib/study-lessons-import";

async function dryRun() {
  const english: { url: string; startDate: string }[] = []; // the other languages take their dates from it
  for (const language of LESSON_LANGUAGES) {
    for (const manual of await listManuals(language)) {
      const read = await readManual(manual, language, english);
      if (language === "eng") english.push(...read.rows);
      for (const { startDate, title, content, helps } of read.rows) {
        console.log(`${startDate} ${title} | lesson ${content.length} | ${helps ? `${helps.title} ${helps.text.length}` : "no Scripture Helps"}`);
      }
      console.log(summaryOf(manual, language, read));
    }
  }
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  if (args.includes("--dry-run")) return dryRun();
  const [host] = args;
  const database = new URL(process.env.DATABASE_URL!).hostname;
  if (!host || database.split(".")[0] !== host) throw new Error(`Usage: db:load-lessons -- <database host> | --dry-run. DATABASE_URL is on ${database}`);
  for (const language of LESSON_LANGUAGES) {
    for (const manual of await listManuals(language)) console.log(await loadManual(manual, language));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
