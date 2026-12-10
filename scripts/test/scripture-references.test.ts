/**
 * Multi-reference scripture parser (`src/lib/scripture/references.ts`).
 * Run: `pnpm run test:scripture-references` — pure and deterministic, no network.
 *
 * Expected values use a compact form: "<book> <ch>[:<start>-<end>]" per span,
 * spans of one reference joined by "|", references joined by "; ".
 */
import {
  lastReferenceIn,
  parseReferences,
  resolveFollowUpReference,
  verseUrl,
  type ParsedReference,
} from "@/lib/scripture/references";
import { BOOK_LANGUAGES, BOOK_NAME_ROWS } from "@/lib/scripture/books";

let failures = 0;
let total = 0;
function check(label: string, cond: boolean, detail = "") {
  total += 1;
  if (!cond) failures += 1;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail && !cond ? `  (${detail})` : ""}`);
}

function compact(refs: ParsedReference[]): string {
  return refs
    .map((ref) =>
      ref.spans
        .map((span) =>
          span.start === undefined
            ? `${ref.bookId} ${span.chapter}`
            : `${ref.bookId} ${span.chapter}:${span.start}-${span.end ?? ""}`
        )
        .join("|")
    )
    .join("; ");
}

const cases: [string, string][] = [
  // The Zaccaria 9:9-11 bug: every punctuation style
  ["Zaccaria 9:9-11", "zech 9:9-11"],
  ["Zac 9:9-11", "zech 9:9-11"],
  ["Zc 9:9-11", "zech 9:9-11"],
  ["Zaccaria 9,9-11", "zech 9:9-11"],
  ["Zaccaria 9.9-11", "zech 9:9-11"],
  ["zaccaria 9 : 9 - 11", "zech 9:9-11"],
  ["Zaccaria 9:9–11", "zech 9:9-11"],
  ["Zaccaria 9:9 al 11", "zech 9:9-11"],
  ["Zaccaria 9 versetti 9-11", "zech 9:9-11"],
  ["Zaccaria capitolo 9 versetti 9-11", "zech 9:9-11"],
  ["Zechariah 9:9-11", "zech 9:9-11"],
  ["Zech. 9:9-11", "zech 9:9-11"],
  ["Zaccaria 9", "zech 9"],
  // Bible, Italian and English abbreviations
  ["Gv 3:16", "john 3:16-16"],
  ["Giovanni 3:16", "john 3:16-16"],
  ["John 3:16", "john 3:16-16"],
  ["Mt 5:3-12", "matt 5:3-12"],
  ["Matteo 5:3-12", "matt 5:3-12"],
  ["Matt. 5:3-12", "matt 5:3-12"],
  ["Mc 1:1", "mark 1:1-1"],
  ["Lc 2:1-14", "luke 2:1-14"],
  ["At 2:38", "acts 2:38-38"],
  ["Rm 8:28", "rom 8:28-28"],
  ["1 Cor 13:4-7", "1-cor 13:4-7"],
  ["1 Corinzi 13:4-7", "1-cor 13:4-7"],
  ["1Cor 13:4", "1-cor 13:4-4"],
  ["Gc 1:5", "james 1:5-5"],
  ["Giacomo 1:5", "james 1:5-5"],
  ["James 1:5", "james 1:5-5"],
  ["Is 53:3-5", "isa 53:3-5"],
  ["Isaia 53", "isa 53"],
  ["Genesi 1:1", "gen 1:1-1"],
  ["Sal 23:1-4", "ps 23:1-4"],
  ["Sal 23", ""], // "sal" is a strict alias: chapter:verse required
  ["Salmi 23:1", "ps 23:1-1"],
  ["Psalm 23", "ps 23"],
  ["1 Giovanni 4:8", "1-jn 4:8-8"],
  ["Apocalisse 21:4", "rev 21:4-4"],
  // Book of Mormon
  ["1 Ne. 3:7", "1-ne 3:7-7"],
  ["1 Nefi 3:7", "1-ne 3:7-7"],
  ["1 Nephi 3:7", "1-ne 3:7-7"],
  ["2 Ne 2:25", "2-ne 2:25-25"],
  ["Mosia 2:17", "mosiah 2:17-17"],
  ["Mosiah 2:17", "mosiah 2:17-17"],
  ["Alma 32:21", "alma 32:21-21"],
  ["Alma 32:21,27", "alma 32:21-21|alma 32:27-27"],
  ["Alma 32:21, 27-28", "alma 32:21-21|alma 32:27-28"],
  ["Alma 32:21 e 27", "alma 32:21-21|alma 32:27-27"],
  ["Alma 32:21-33:5", "alma 32:21-|alma 33:1-5"],
  ["Alma 32", "alma 32"],
  ["Alma 32-34", "alma 32|alma 33|alma 34"],
  ["Eter 12:6", "ether 12:6-6"],
  ["Ether 12:27", "ether 12:27-27"],
  ["Moroni 10:4-5", "moro 10:4-5"],
  ["Moro. 10:4", "moro 10:4-4"],
  ["Helaman 5:12", "hel 5:12-12"],
  ["Hel. 5:12", "hel 5:12-12"],
  // D&C and Pearl of Great Price
  ["DeA 4:2", "dc 4:2-2"],
  ["D&A 4:2", "dc 4:2-2"],
  ["D&C 76:22-24", "dc 76:22-24"],
  ["D & C 76:22", "dc 76:22-22"],
  ["Dottrina e Alleanze 89", "dc 89"],
  ["Doctrine and Covenants 121:7-8", "dc 121:7-8"],
  ["JS—S 1:15-17", "js-h 1:15-17"],
  ["JS-S 1:17", "js-h 1:17-17"],
  ["JS—H 1:17", "js-h 1:17-17"],
  ["Joseph Smith - Storia 1:15-17", "js-h 1:15-17"],
  ["Joseph Smith—History 1:17", "js-h 1:17-17"],
  ["Mosè 1:39", "moses 1:39-39"],
  ["Moses 1:39", "moses 1:39-39"],
  ["Abrahamo 3:22", "abr 3:22-22"],
  ["AdF 1:13", "a-of-f 1:13-13"],
  // Several references in one message
  ["Mosia 2:17; Giacomo 1:5", "mosiah 2:17-17; james 1:5-5"],
  ["Alma 32:21; 33:5", "alma 32:21-21|alma 33:5-5"],
  ["2 Nefi 2:25, 2 Nefi 31:20", "2-ne 2:25-25; 2-ne 31:20-20"],
  ["confronta Alma 32:21 con Ebrei 11:1", "alma 32:21-21; heb 11:1-1"],
  ["Cosa dice Zac 9:9? E Matteo 21:5?", "zech 9:9-9; matt 21:5-5"],
  ["What do John 3:16 and Moroni 7:47 teach?", "john 3:16-16; moro 7:47-47"],
  // Not references
  ["Is the Book of Mormon true?", ""],
  ["il Libro di Mormon è vero", ""],
  ["Mal di testa", ""],
  ["Col tempo capirò", ""],
  ["At 5 pm we meet", ""],
  ["Alma 99:1", ""],
  ["Ho 3 figli", ""],
  ["Atti degli Apostoli", ""],
  // A comma after a range lists more verses (review B2)
  ["Moroni 10:3-5,32", "moro 10:3-5|moro 10:32-32"],
  ["Isaia 53:3-5, 7", "isa 53:3-5|isa 53:7-7"],
  ["Alma 32:21-27,33:1", "alma 32:21-27|alma 33:1-1"],
  ["Matteo 5:3-12, 14", "matt 5:3-12|matt 5:14-14"],
  ["Genesi 1:1-3, 2:4", "gen 1:1-3|gen 2:4-4"],
  ["Moroni 10,3-5,32", "moro 10:3-5|moro 10:32-32"],
  // ...while "," between chapter and verse still crosses chapters with ","
  ["Zaccaria 9,9-10,3", "zech 9:9-|zech 10:1-3"],
  // Strict aliases need a capital initial (review S4)
  ["let's meet at 5:30", ""],
  ["I woke up at 6:15", ""],
  ["this is 3:1 odds", ""],
  ["At 5:30", "acts 5:30-30"],
  ["Is 3:1", "isa 3:1-1"],
];

for (const [input, expected] of cases) {
  const got = compact(parseReferences(input));
  check(`parse ${JSON.stringify(input)}`, got === expected, `got ${JSON.stringify(got)}, want ${JSON.stringify(expected)}`);
}

// Every book name and abbreviation of every language in scripture_book_names parses.
{
  const bad = BOOK_NAME_ROWS.flatMap((row) =>
    [row.name, ...row.abbreviations]
      .filter((name) => parseReferences(`${name} 1:1`)[0]?.bookId !== row.book_id)
      .map((name) => `${row.language}:${name}`)
  );
  check(`every name/abbreviation of ${BOOK_LANGUAGES.join("+")} parses to its book`, bad.length === 0, bad.join(", "));
}

// raw / index point back into the original text
{
  const text = "Leggi Zaccaria 9,9-11 per favore";
  const [ref] = parseReferences(text);
  check("raw keeps the original text", ref?.raw === "Zaccaria 9,9-11", ref?.raw);
  check("index points into the input", text.slice(ref?.index ?? 0).startsWith("Zaccaria"));
}

// Alias language
check("Zac is an Italian alias", parseReferences("Zac 9:9")[0]?.aliasLanguage === "ita");
check("Zech is an English alias", parseReferences("Zech 9:9")[0]?.aliasLanguage === "eng");
check("Alma is shared", parseReferences("Alma 32:21")[0]?.aliasLanguage === null);

// Follow-ups resolved against the last reference
const zech9 = lastReferenceIn(["Parlami di Zaccaria 9"]);
const followUps: [string, string][] = [
  ["riportami i versi dal 9 all'11", "zech 9:9-11"],
  ["dal 9 al 11", "zech 9:9-11"],
  ["dal versetto 9 al versetto 11", "zech 9:9-11"],
  ["versetti 9-11", "zech 9:9-11"],
  ["e il versetto 12?", "zech 9:12-12"],
  ["verso 12", "zech 9:12-12"],
  ["from 9 to 11", "zech 9:9-11"],
  ["verses 9 and 11", "zech 9:9-9|zech 9:11-11"], // "and" lists verses
  ["versi 9 e 11", "zech 9:9-9|zech 9:11-11"],
  ["e dal 9 all'11?", "zech 9:9-11"],
  // Not verses of Zaccaria 9 (review S4)
  ["da 1 a 3 volte al giorno", ""],
  ["from 2 to 5 years", ""],
  ["in the verse 3 of the hymn", ""],
  ["e il capitolo 10?", "zech 10"],
  ["dal 9 all'11 luglio", ""],
  ["grazie mille", ""],
];
for (const [input, expected] of followUps) {
  const ref = resolveFollowUpReference(input, zech9);
  const got = ref ? compact([ref]) : "";
  check(`follow-up ${JSON.stringify(input)}`, got === expected, `got ${JSON.stringify(got)}`);
}
check("no follow-up without a previous reference", resolveFollowUpReference("dal 9 all'11", null) === null);
check("chapter follow-up beyond the book", resolveFollowUpReference("capitolo 40", zech9) === null);
check(
  "lastReferenceIn takes the newest message's last reference",
  compact([lastReferenceIn(["Alma 32", "Mosia 2:17 e poi Giacomo 1:5", "grazie"])!]) === "james 1:5-5"
);

// URLs
check(
  "verse url highlights the range",
  verseUrl("zech", 9, "ita", 9, 11) === "https://www.churchofjesuschrist.org/study/scriptures/ot/zech/9?lang=ita&id=p9-p11#p9"
);
check(
  "single verse url",
  verseUrl("john", 3, "eng", 16) === "https://www.churchofjesuschrist.org/study/scriptures/nt/john/3?lang=eng&id=p16#p16"
);
check(
  "chapter url has no highlight",
  verseUrl("alma", 32, "ita") === "https://www.churchofjesuschrist.org/study/scriptures/bofm/alma/32?lang=ita"
);

console.log(`\n${total - failures}/${total} passed`);
if (failures > 0) process.exit(1);
