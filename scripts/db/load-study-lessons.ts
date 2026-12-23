/**
 * Load the "Come, Follow Me" manuals the Church's site lists now (this year's and next year's)
 * into `study_lessons`, in English, Italian and Spanish:
 *
 *   pnpm run db:load-lessons -- ep-frosty-hill-avoq9jg8-pooler
 *
 * The argument is the database host it may write to, up to the first dot: with any other DATABASE_URL it stops.
 * Under a minute per manual and language. It rewrites the lessons already there, so it also
 * picks up corrections; new manuals come by themselves with /api/cron/study-lessons.
 */
import { LESSON_LANGUAGES, listManuals, loadManual } from "@/lib/study-lessons-import";

async function main() {
  const [host] = process.argv.slice(2).filter((arg) => arg !== "--");
  const database = new URL(process.env.DATABASE_URL!).hostname;
  if (!host || database.split(".")[0] !== host) throw new Error(`Usage: db:load-lessons -- <database host>. DATABASE_URL is on ${database}`);
  for (const language of LESSON_LANGUAGES) {
    for (const manual of await listManuals(language)) console.log(await loadManual(manual, language));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
