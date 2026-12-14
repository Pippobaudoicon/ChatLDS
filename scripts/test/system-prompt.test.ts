/**
 * Pure tests for the answer format the system prompt asks for: inline [N]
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
  check(`${style}: no longer asks to cite by title`, !prompt.includes("Cite sources by title"));
}

// Personal revelation: the section, the identity line, and the fixed pool of
// revelation passages (links verified by hand) in every style and with
// RAG_VERSE_TABLE on and off.
const REVELATION_POOL_PATHS = [
  "bofm/moro/10?lang=LANG&id=p4-p5#p4",
  "nt/james/1?lang=LANG&id=p5-p6#p5",
  "dc-testament/dc/9?lang=LANG&id=p7-p9#p7",
  "dc-testament/dc/8?lang=LANG&id=p2-p3#p2",
  "bofm/alma/5?lang=LANG&id=p45-p46#p45",
  "bofm/alma/32?lang=LANG&id=p27-p28#p27",
  "bofm/2-ne/32?lang=LANG&id=p3,p5#p3",
  "nt/john/14?lang=LANG&id=p26#p26",
];
const previousVerseTable = process.env.RAG_VERSE_TABLE;
for (const flag of ["0", "1"]) {
  process.env.RAG_VERSE_TABLE = flag;
  for (const style of RESPONSE_STYLE_IDS) {
    const prompt = buildSystemPrompt(style);
    const tag = `${style} (RAG_VERSE_TABLE=${flag})`;
    check(`${tag}: identity does not replace personal revelation`, prompt.includes("not to replace personal revelation through the Holy Ghost"));
    check(`${tag}: has the Personal revelation section`, prompt.includes("\nPersonal revelation:\n- Tell objective questions from personal ones."));
    check(`${tag}: objective questions get no invitation`, prompt.includes("without hedging and without an invitation to pray"));
    check(`${tag}: invitation is not appended to every answer`, prompt.includes("Never append it to every answer."));
    check(`${tag}: style voice adapts the invitation`, prompt.split("\n\nOpening:")[0].includes("(see Personal revelation)"));
    check(`${tag}: grounding names the pool as its only exception`, prompt.includes("The only exception is the list of revelation passages under Personal revelation"));
    check(
      `${tag}: pool has every passage in English and Italian`,
      REVELATION_POOL_PATHS.every((path) =>
        ["eng", "ita"].every((lang) => prompt.includes(`](https://www.churchofjesuschrist.org/study/scriptures/${path.replace("LANG", lang)})`))
      )
    );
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

console.log(`\n${total - failures}/${total} passed`);
if (failures > 0) process.exit(1);
