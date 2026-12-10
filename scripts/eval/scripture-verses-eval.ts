/**
 * Deterministic eval of explicit verse references (offline, no model, no network).
 *
 *   pnpm run eval:verses -- [lds-scraper dir]   # default: $LDS_SCRAPER_DIR or ../lds-scraper
 *
 * For ~50 references written the way users write them, it checks:
 *   - parse: book + chapter + verses resolved exactly;
 *   - v2 (get_verses): every requested verse reaches the model, numbered, whole;
 *   - v1 baseline: whether the old path (v1 vector chunks of that chapter, cut at
 *     1200 characters by toToolChunk) contained the text of every requested verse.
 * Exit code 1 if any v2 check fails.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { toToolChunk } from "@/lib/rag/tools/shared/chunk-formatting";
import { parseReferences, type ParsedReference } from "@/lib/scripture/references";
import { createFileVerseStore } from "@/lib/scripture/verse-store";
import { fetchVerseChunks } from "@/lib/scripture/verses";
import type { CorpusLanguage, SourceChunk } from "@/lib/types";

// [input, language, expected "book ch:v1,v2,..."]
const CASES: [string, CorpusLanguage, string][] = [
  ["Zaccaria 9:9-11", "ita", "zech 9:9,10,11"],
  ["Zac 9,9-11", "ita", "zech 9:9,10,11"],
  ["Zaccaria 9.9-11", "ita", "zech 9:9,10,11"],
  ["Zechariah 9:9-11", "eng", "zech 9:9,10,11"],
  ["Gv 3:16", "ita", "john 3:16"],
  ["John 3:16-17", "eng", "john 3:16,17"],
  ["Mt 5:3-12", "ita", "matt 5:3,4,5,6,7,8,9,10,11,12"],
  ["Matthew 5:14-16", "eng", "matt 5:14,15,16"],
  ["Lc 2:10-11", "ita", "luke 2:10,11"],
  ["Luca 15:4-7", "ita", "luke 15:4,5,6,7"],
  ["Gc 1:5-6", "ita", "james 1:5,6"],
  ["James 1:5", "eng", "james 1:5"],
  ["Is 53:3-5", "ita", "isa 53:3,4,5"],
  ["Isaiah 55:8-9", "eng", "isa 55:8,9"],
  ["Genesi 1:26-27", "ita", "gen 1:26,27"],
  ["Esodo 20:3-17", "ita", "ex 20:3,4,5,6,7,8,9,10,11,12,13,14,15,16,17"],
  ["Sal 23:1-6", "ita", "ps 23:1,2,3,4,5,6"],
  ["Proverbi 3:5-6", "ita", "prov 3:5,6"],
  ["Malachia 3:10", "ita", "mal 3:10"],
  ["Amos 3:7", "eng", "amos 3:7"],
  ["1 Cor 13:4-8", "ita", "1-cor 13:4,5,6,7,8"],
  ["Rm 8:38-39", "ita", "rom 8:38,39"],
  ["Ebrei 11:1", "ita", "heb 11:1"],
  ["Apocalisse 21:4", "ita", "rev 21:4"],
  ["Giovanni 14:15, 21", "ita", "john 14:15|14:21"],
  ["1 Ne. 3:7", "ita", "1-ne 3:7"],
  ["1 Nephi 11:16-17", "eng", "1-ne 11:16,17"],
  ["2 Nefi 2:25", "ita", "2-ne 2:25"],
  ["2 Ne 31:19-20", "ita", "2-ne 31:19,20"],
  ["Mosia 2:17", "ita", "mosiah 2:17"],
  ["Mosiah 3:19", "eng", "mosiah 3:19"],
  ["Alma 32:21,27", "ita", "alma 32:21|32:27"],
  ["Alma 32:21-33:2", "ita", "alma 32:21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43|33:1,2"],
  ["Alma 7:11-13", "ita", "alma 7:11,12,13"],
  ["Alma 37:6-7", "eng", "alma 37:6,7"],
  ["Helaman 5:12", "ita", "hel 5:12"],
  ["3 Nefi 11:10-11", "ita", "3-ne 11:10,11"],
  ["Eter 12:6", "ita", "ether 12:6"],
  ["Ether 12:27", "eng", "ether 12:27"],
  ["Moroni 10:4-5", "ita", "moro 10:4,5"],
  ["Moro. 7:45-48", "eng", "moro 7:45,46,47,48"],
  ["DeA 4:2", "ita", "dc 4:2"],
  ["D&C 76:22-24", "eng", "dc 76:22,23,24"],
  ["Dottrina e Alleanze 121:7-8", "ita", "dc 121:7,8"],
  ["D&A 89:18-21", "ita", "dc 89:18,19,20,21"],
  ["JS—S 1:15-17", "ita", "js-h 1:15,16,17"],
  ["Joseph Smith - Storia 1:17", "ita", "js-h 1:17"],
  ["Mosè 1:39", "ita", "moses 1:39"],
  ["Abrahamo 3:22-23", "ita", "abr 3:22,23"],
  ["Mosia 2:17; Giacomo 1:5", "ita", "mosiah 2:17; james 1:5"],
];

function expectedOf(refs: ParsedReference[], counts: Map<string, number>): string {
  return refs
    .map((ref) =>
      `${ref.bookId} ` +
      ref.spans
        .map((span) => {
          const end = span.end ?? counts.get(`${ref.bookId}:${span.chapter}`) ?? 0;
          const verses = [];
          for (let v = span.start ?? 1; v <= end; v += 1) verses.push(v);
          return `${span.chapter}:${verses.join(",")}`;
        })
        .join("|")
    )
    .join("; ");
}

const squash = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();

async function main() {
  const scraper = path.resolve(process.argv[2] ?? process.env.LDS_SCRAPER_DIR ?? path.join(process.cwd(), "..", "lds-scraper"));
  const store = createFileVerseStore(path.join(scraper, "data", "verses"));

  // v1 chunks per language+book+chapter, for the baseline.
  const v1 = new Map<string, SourceChunk[]>();
  for (const language of ["ita", "eng"] as const) {
    const file = path.join(scraper, "data", "chunks", "scriptures", language, `scriptures_${language}.jsonl`);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line) as { id: string; text: string; chapter: number };
      const key = `${language}:${r.id.split(":")[2]}:${r.chapter}`;
      const list = v1.get(key) ?? [];
      list.push({ id: r.id, text: r.text, source: "scriptures", score: 0, language });
      v1.set(key, list);
    }
  }

  let parseOk = 0;
  let v2Ok = 0;
  let v1Ok = 0;
  let v1Checked = 0;
  const rows: string[] = [];
  for (const [input, language, expected] of CASES) {
    const refs = parseReferences(input);
    // chapter lengths for open-ended spans
    const counts = new Map<string, number>();
    for (const ref of refs)
      for (const span of ref.spans)
        counts.set(`${ref.bookId}:${span.chapter}`, (await store.getVerses(language, ref.bookId, span.chapter)).length);
    const parsed = expectedOf(refs, counts);
    const parseGood = parsed === expected;

    const { chunks } = await fetchVerseChunks(refs, language, store);
    const toModel = chunks.map((chunk) => toToolChunk(chunk).text).join("\n");
    let v2Good = parseGood;
    let v1Good = true;
    let v1Has = false;
    for (const ref of refs)
      for (const span of ref.spans) {
        const verses = await store.getVerses(language, ref.bookId, span.chapter, span.start, span.end);
        const truncatedV1 = (v1.get(`${language}:${ref.bookId}:${span.chapter}`) ?? []).map((c) => squash(toToolChunk(c).text)).join(" ");
        v1Has ||= truncatedV1.length > 0;
        for (const verse of verses) {
          // v2: the numbered verse line, whole
          if (!toModel.includes(`${verse.verse} `) || !squash(toModel).includes(squash(verse.text))) v2Good = false;
          // v1: the verse's text somewhere in the truncated chunks of its chapter
          if (!truncatedV1.includes(squash(verse.text))) v1Good = false;
        }
      }
    parseOk += parseGood ? 1 : 0;
    v2Ok += v2Good ? 1 : 0;
    if (v1Has) {
      v1Checked += 1;
      v1Ok += v1Good ? 1 : 0;
    }
    rows.push(
      `${parseGood ? "ok  " : "FAIL"} ${v2Good ? "ok  " : "FAIL"} ${v1Has ? (v1Good ? "ok  " : "cut ") : "n/a "} ${input}${parseGood ? "" : `  (parsed ${parsed})`}`
    );
  }
  console.log("parse v2   v1   reference");
  console.log(rows.join("\n"));
  console.log(
    `\nparse ${parseOk}/${CASES.length} · v2 get_verses complete ${v2Ok}/${CASES.length} · v1 baseline complete ${v1Ok}/${v1Checked}`
  );
  if (v2Ok < CASES.length) process.exit(1);
}

void main();
