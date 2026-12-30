/**
 * The "Novità" list and its public endpoint.
 *
 * Run: `pnpm run test:whats-new`
 */
import assert from "node:assert/strict";
import { GET } from "@/app/api/whats-new/route";
import { WHATS_NEW } from "@/lib/whats-new";

const dates = WHATS_NEW.map((item) => item.date);
assert.deepEqual(dates, [...dates].sort().reverse(), "newest first");
assert.equal(new Set(WHATS_NEW.map((item) => item.id)).size, WHATS_NEW.length, "unique ids");

for (const { id, date, on, web, app, ita, eng, spa } of WHATS_NEW) {
  assert.match(id, /^[a-z0-9-]+$/, id);
  assert.equal(new Date(date).toISOString().slice(0, 10), date, id);
  for (const text of [ita, eng, spa]) assert.ok(text.title.trim() && text.body.trim(), `${id}: a language is missing`);
  if (web) assert.match(web, /^0\.12\.\d+$/, id);
  if (app) assert.match(app, /^0\.1\.\d+$/, id);
  assert.equal(Boolean(web), on !== "app", `${id}: web version`);
  assert.equal(Boolean(app), on !== "web", `${id}: app version`);
}

async function items(query: string) {
  return (await GET(new Request(`http://localhost/api/whats-new${query}`)).json()).items;
}

async function main() {
  const [first] = WHATS_NEW;
  assert.equal((await items("?language=ita"))[0].title, first.ita.title);
  assert.equal((await items("?language=spa"))[0].body, first.spa.body);
  assert.equal((await items(""))[0].title, first.eng.title);
  assert.equal((await items("?language=fra"))[0].title, first.eng.title);
  assert.equal((await items("?language=ita")).length, WHATS_NEW.length);
  console.log(`PASS  whats-new (${WHATS_NEW.length} items)`);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
