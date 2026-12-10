/**
 * The requested passage reaches the model whole (Zaccaria 9:9-11 lost verse 11
 * to the 1200-character tool preview). Run: `pnpm run test:scripture-passage-text`.
 */
import { toPassagePayload } from "@/lib/rag/tools/lookup-scripture-passage/tool";
import type { SourceChunk } from "@/lib/types";

let failures = 0;
function check(label: string, cond: boolean, detail = "") {
  if (!cond) failures += 1;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail && !cond ? `  (${detail})` : ""}`);
}

// Same length as scriptures:ita:zech:9:1-10:v1 (1512 characters), ending with verse 10.
const ending = "…egli annuncerà la pace alle nazioni, e il suo dominio si estenderà da un mare all'altro.";
const passageText = "x".repeat(1512 - ending.length) + ending;
const passage: SourceChunk = {
  id: "scriptures:ita:zech:9:1-10:v1",
  text: passageText,
  source: "scriptures",
  score: 1,
  language: "ita",
  book: "Zaccaria",
  chapter: 9,
  verse: "1-10",
};
const nextPassage: SourceChunk = { ...passage, id: "scriptures:ita:zech:9:11-17:v1", verse: "11-17", text: "11 …" };
const related: SourceChunk = { ...passage, id: "scriptures:ita:matt:21:1-11:v1", book: "Matteo", chapter: 21, verse: "1-11" };

const payload = toPassagePayload(
  [
    { chunk: passage, citationIndex: 1 },
    { chunk: nextPassage, citationIndex: 2 },
    { chunk: related, citationIndex: 3 },
  ],
  new Set([passage.id, nextPassage.id])
);

check("fixture is 1512 characters", passageText.length === 1512, String(passageText.length));
check("1512-character passage chunk arrives whole", payload.chunks[0].text === passageText);
check("its last verse is present", payload.chunks[0].text.endsWith(ending));
check("related chunk keeps the 1200-character preview", payload.chunks[2].text.length === 1203, String(payload.chunks[2].text.length));
check(
  "verse ranges listed",
  JSON.stringify(payload.passageVerses) === JSON.stringify(["Zaccaria 9:1-10", "Zaccaria 9:11-17"]),
  JSON.stringify(payload.passageVerses)
);
check("instruction not to call a covered verse unavailable", /never say it is unavailable/.test(payload.passageNote ?? ""));

const fallback = toPassagePayload([{ chunk: related, citationIndex: 1 }], new Set());
check("no strict passage: no ranges, preview cut", fallback.passageVerses === undefined && fallback.chunks[0].text.length === 1203);

if (failures > 0) process.exit(1);
console.log("\nAll scripture-passage-text checks passed");
