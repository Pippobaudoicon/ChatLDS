/**
 * Pure tests for the answer format the system prompt asks for: inline code
 * markers and linked source names, with no closing list of sources.
 *
 * Run: `pnpm run test:system-prompt`
 */
import { linkifyInlineCitations } from "@/lib/rag/citation-links";
import { buildSystemPrompt, RESPONSE_STYLE_IDS } from "@/lib/rag/system-prompt";
import type { SourceChunk } from "@/lib/types";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean) => {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

for (const style of RESPONSE_STYLE_IDS) {
  const prompt = buildSystemPrompt(style);
  check(`${style}: forbids a closing list of sources`, prompt.includes("Do not add a closing list"));
  check(`${style}: asks for linked source names`, prompt.includes("write that name as a markdown link"));
  check(`${style}: to study a week, come_follow_me with the Scripture Helps`, prompt.includes("call come_follow_me with study true"));
  check(`${style}: what is studied, or when, still needs a short answer`, prompt.includes("needs come_follow_me alone and a short answer"));
  check(`${style}: a study of the week ends with personal revelation and is no class plan`, prompt.includes("to seek personal revelation in prayer and to listen to the Spirit. It explains the week to who is studying it: it is not a plan for teaching a class."));
  check(`${style}: no longer asks to cite by title`, !prompt.includes("Cite sources by title"));
}

// Personal revelation: the section, the identity line, and the pool of
// revelation passages, fetched with the scripture tool of each RAG_VERSE_TABLE
// state, in every style.
const REVELATION_POOL = [
  "Moroni 10:4-5 (Italian: Moroni 10:4-5)",
  "James 1:5-6 (Italian: Giacomo 1:5-6)",
  "Doctrine and Covenants 9:7-9 (Italian: Dottrina e Alleanze 9:7-9)",
  "Doctrine and Covenants 8:2-3 (Italian: Dottrina e Alleanze 8:2-3)",
  "Alma 5:45-46 (Italian: Alma 5:45-46)",
  "Alma 32:27-28 (Italian: Alma 32:27-28)",
  "2 Nephi 32:3, 5 (Italian: 2 Nefi 32:3, 5)",
  "John 14:26 (Italian: Giovanni 14:26)",
];
const previousVerseTable = process.env.RAG_VERSE_TABLE;
for (const flag of ["0", "1"]) {
  process.env.RAG_VERSE_TABLE = flag;
  const tool = flag === "1" ? "get_verses" : "lookup_scripture_passage";
  for (const style of RESPONSE_STYLE_IDS) {
    const prompt = buildSystemPrompt(style);
    const tag = `${style} (RAG_VERSE_TABLE=${flag})`;
    check(`${tag}: identity does not replace personal revelation`, prompt.includes("not to replace personal revelation through the Holy Ghost"));
    check(`${tag}: has the Personal revelation section`, prompt.includes("\nPersonal revelation:\n- Tell objective questions from personal ones."));
    check(`${tag}: objective questions get no invitation`, prompt.includes("without hedging and without an invitation to pray"));
    check(`${tag}: invitation is not appended to every answer`, prompt.includes("Never append it to every answer."));
    check(`${tag}: style voice adapts the invitation`, prompt.split("\n\nOpening:")[0].includes("(see Personal revelation)"));
    check(`${tag}: pool passages are fetched with ${tool}`, prompt.includes(`fetch them with ${tool} in the same tool round`));
    check(`${tag}: invitation names prayer and the Holy Ghost`, prompt.includes("the invitation names both prayer and the Holy Ghost"));
    check(`${tag}: pool passage carries its own code`, prompt.includes("the code of its own retrieved chunk, never another chunk's"));
    check(`${tag}: D&C 9 is a pattern, not a rule for every decision`, prompt.includes("present it as a pattern for seeking revelation, not as a rule for every decision"));
    check(`${tag}: pool lists every passage in English and Italian`, REVELATION_POOL.every((entry) => prompt.includes(`  - ${entry}: `)));
    check(`${tag}: grounding has no exception and the pool no urls`, !prompt.includes("The only exception") && !prompt.includes("study/scriptures"));
  }
}
if (previousVerseTable === undefined) delete process.env.RAG_VERSE_TABLE;
else process.env.RAG_VERSE_TABLE = previousVerseTable;

// The format the prompt asks for must survive the client's citation rewrite: the
// title link stays as written and only the [N] marker becomes a link.
const sources = [{ url: "https://example.org/alma-32" }] as SourceChunk[];
check(
  "title link is kept and the [N] marker is linked",
  linkifyInlineCitations("[Alma 32:21](https://example.org/alma-32) teaches faith [1].", sources) ===
    "[Alma 32:21](https://example.org/alma-32) teaches faith [\\[1\\]](https://example.org/alma-32)."
);
check(
  "a linked name that is only a number is not treated as a marker",
  linkifyInlineCitations("[1](https://example.org/other)", sources) === "[1](https://example.org/other)"
);
const eightSources = Array<SourceChunk>(8).fill(sources[0]);
check(
  "a year at the end of the answer is not a list of citations",
  linkifyInlineCitations("tra il 1820 e il 1823.", eightSources) === "tra il 1820 e il 1823."
);

console.log(`\n${total - failures}/${total} passed`);
if (failures > 0) process.exit(1);
