import booksJson from "./books.json";

/**
 * Scripture reference parser (multi-reference, punctuation-preserving).
 *
 * Book data (names, Church/CEI/English abbreviations, aliases) comes from
 * lds-scraper `export-verses` (`data/verses/scripture_books.json`), copied to
 * `books.json`. Unlike the legacy `parseScriptureSelection`, this parser keeps
 * `: , . ; -` so "Zaccaria 9,9-11", "Zac 9.9-11", "Alma 32:21,27",
 * "Alma 32:21-33:5" and "Mosia 2:17; Giacomo 1:5" all resolve exactly.
 */

export interface ScriptureBook {
  book_id: string;
  volume: string;
  ord: number;
  name_eng: string;
  name_ita: string;
  chapters: number;
  abbr_eng: string;
  abbr_ita: string;
  aliases: string[];
  strict_aliases: string[];
}

export const SCRIPTURE_BOOK_LIST = booksJson as ScriptureBook[];
export const BOOK_BY_ID = new Map(SCRIPTURE_BOOK_LIST.map((book) => [book.book_id, book]));

/**
 * Verses of one chapter. No `start`: the whole chapter. `start` without `end`:
 * from `start` to the end of the chapter (first half of a cross-chapter range).
 */
export interface VerseSpan {
  chapter: number;
  start?: number;
  end?: number;
}

export interface ParsedReference {
  bookId: string;
  spans: VerseSpan[];
  /** The reference as written in the input. */
  raw: string;
  /** Offset of `raw` in the input. */
  index: number;
  /** True when the book was named with an Italian-only alias ("Zac", "Giovanni"), false for English-only, null if shared ("Alma"). */
  italianAlias: boolean | null;
}

// ── normalization (length-preserving, so match offsets map back to the input) ──

const DASHES = /[‐-―−]/;

/** Lowercase, strip accents, unify dashes; one output char per input UTF-16 unit. */
export function foldText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (DASHES.test(ch)) {
      out += "-";
      continue;
    }
    if (ch === "’" || ch === "‘") {
      out += "'";
      continue;
    }
    const base = ch.normalize("NFD")[0]?.toLowerCase() ?? ch;
    out += base.length === 1 ? base : ch;
  }
  return out;
}

/** Canonical alias key: separators -> one space, "d & c" -> "d&c", "1ne" -> "1 ne". */
function aliasKey(text: string): string {
  return foldText(text)
    .replace(/[._-]/g, " ")
    .replace(/\s*&\s*/g, "&")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function aliasPattern(alias: string): string {
  const tokens = aliasKey(alias).split(" ");
  let out = "";
  tokens.forEach((token, i) => {
    if (i > 0) out += /^\d+$/.test(tokens[i - 1]) ? "[\\s._-]*" : "[\\s._-]+";
    out += escapeRegExp(token).replace(/&/g, "\\s*&\\s*");
  });
  return out;
}

const ITALIAN_KEYS = new Set<string>();
const ENGLISH_KEYS = new Set<string>();
const ALIAS_TO_BOOK = new Map<string, ScriptureBook>();
const STRICT_KEYS = new Set<string>();
for (const book of SCRIPTURE_BOOK_LIST) {
  ITALIAN_KEYS.add(aliasKey(book.name_ita));
  ITALIAN_KEYS.add(aliasKey(book.abbr_ita));
  ENGLISH_KEYS.add(aliasKey(book.name_eng));
  ENGLISH_KEYS.add(aliasKey(book.abbr_eng));
  for (const alias of book.aliases) ALIAS_TO_BOOK.set(aliasKey(alias), book);
  for (const alias of book.strict_aliases) STRICT_KEYS.add(aliasKey(alias));
}

// Longest alias first, so "1 giovanni" wins over "giovanni" and "joseph smith storia" over "joseph".
const ALIAS_RX = new RegExp(
  `(?<![a-z0-9&])(${[...ALIAS_TO_BOOK.keys()]
    .sort((a, b) => b.length - a.length)
    .map(aliasPattern)
    .join("|")})\\.?(?![a-z])`,
  "g"
);

// Titles that contain a book name but are not references.
const TITLE_RX = /\b(book of mormon|libro di mormon)\b/g;

// ── body grammar (after the book name), run on folded text ─────────────────

const CHAPTER_WORD = String.raw`(?:(?:capitolo|capitoli|cap\.?|chapters?|ch\.)\s*)?`;
const VERSE_WORD = String.raw`(?:versetti|versetto|versi|verso|vv\.?|vs\.?|v\.|verses?)`;
// chapter -> verse: "9:9", "9,9", "9.9" (no spaces around , and .), "9 versetti 9", "9, v. 9"
const VERSE_SEP = String.raw`(?:\s*:\s*|[.,](?=\d)|\s*,?\s*${VERSE_WORD}\s*)`;
const RANGE_SEP = String.raw`(?:\s*-\s*|\s+(?:al|all'|alla|a|fino al|to|through)\s+)`;

interface Cursor {
  s: string;
  pos: number;
}

function take(cur: Cursor, pattern: string): RegExpExecArray | null {
  const rx = new RegExp(pattern, "y");
  rx.lastIndex = cur.pos;
  const m = rx.exec(cur.s);
  if (m) cur.pos = rx.lastIndex;
  return m;
}

function peek(cur: Cursor, pattern: string): boolean {
  const rx = new RegExp(pattern, "y");
  rx.lastIndex = cur.pos;
  return rx.test(cur.s);
}

// A number that starts the next book ("2 Nefi"), not a verse of this one.
const NEXT_BOOK_AHEAD = String.raw`\d+\s*\.?\s*[a-z&]`;

/** Verse (or verse range) after a verse separator; may cross into a later chapter ("21-33:5"). */
function parseVerseRange(cur: Cursor, chapter: number, spans: VerseSpan[]): void {
  const start = Number(take(cur, String.raw`(\d{1,3})`)![1]);
  const save = cur.pos;
  if (take(cur, RANGE_SEP)) {
    const crossChapter = take(cur, String.raw`(\d{1,3})\s*[:.,]\s*(\d{1,3})`);
    if (crossChapter) {
      const endChapter = Number(crossChapter[1]);
      const endVerse = Number(crossChapter[2]);
      if (endChapter > chapter) {
        spans.push({ chapter, start });
        for (let c = chapter + 1; c < endChapter; c += 1) spans.push({ chapter: c });
        spans.push({ chapter: endChapter, start: 1, end: endVerse });
        return;
      }
      cur.pos = save;
    } else {
      const end = take(cur, String.raw`(\d{1,3})(?![\d:])`);
      if (end && Number(end[1]) >= start) {
        spans.push({ chapter, start, end: Number(end[1]) });
        return;
      }
      cur.pos = save;
    }
  }
  spans.push({ chapter, start, end: start });
}

interface Body {
  spans: VerseSpan[];
  hasVerse: boolean;
  end: number;
}

function parseBody(s: string, pos: number): Body | null {
  const cur: Cursor = { s, pos };
  take(cur, String.raw`\s*` + CHAPTER_WORD);
  // Not "3 Nefi 2" (a number that names the next book); "9 versetti 9" is fine.
  const ch = take(cur, String.raw`(\d{1,3})(?!\d|\s*(?!${VERSE_WORD})[a-z]{2,}\.?\s*\d)`);
  if (!ch) return null;
  const chapter = Number(ch[1]);
  const spans: VerseSpan[] = [];
  let hasVerse = false;

  if (peek(cur, VERSE_SEP + String.raw`\d`)) {
    take(cur, VERSE_SEP);
    hasVerse = true;
    parseVerseRange(cur, chapter, spans);
    // ", 27" / ", 27-28" / " e 27" (more verses), ", 33:5" (another chapter), "; 3:19" (another chapter)
    for (;;) {
      const save = cur.pos;
      const lastChapter = spans[spans.length - 1].chapter;
      if (take(cur, String.raw`\s*[,;]\s*`) || take(cur, String.raw`\s+(?:e|and|&)\s+`)) {
        const chapterVerse = take(cur, String.raw`(\d{1,3})\s*:\s*(?=\d)`);
        if (chapterVerse) {
          parseVerseRange(cur, Number(chapterVerse[1]), spans);
          continue;
        }
        if (s[save] !== ";" && !peek(cur, NEXT_BOOK_AHEAD) && peek(cur, String.raw`\d{1,3}(?![\d.,:]\d)`)) {
          parseVerseRange(cur, lastChapter, spans);
          continue;
        }
      }
      cur.pos = save;
      break;
    }
  } else {
    // Whole chapters: "32", "32-34", "32, 33".
    spans.push({ chapter });
    const save = cur.pos;
    const range = take(cur, String.raw`\s*-\s*(\d{1,3})(?![\d:.,]\d?)`);
    if (range && Number(range[1]) > chapter) {
      for (let c = chapter + 1; c <= Number(range[1]); c += 1) spans.push({ chapter: c });
    } else {
      cur.pos = save;
      for (;;) {
        const before = cur.pos;
        const more = !peek(cur, String.raw`\s*,\s*` + NEXT_BOOK_AHEAD) && take(cur, String.raw`\s*,\s+(\d{1,3})(?![\d:.,])`);
        if (!more) {
          cur.pos = before;
          break;
        }
        spans.push({ chapter: Number(more[1]) });
      }
    }
  }
  return { spans, hasVerse, end: cur.pos };
}

function aliasLanguage(key: string): boolean | null {
  const ita = ITALIAN_KEYS.has(key);
  const eng = ENGLISH_KEYS.has(key);
  if (ita === eng) return null;
  return ita;
}

/**
 * Every scripture reference in `text`, in order. Ambiguous short aliases
 * ("Is", "Col", "Mal", "At"…) count only with chapter:verse.
 */
export function parseReferences(text: string): ParsedReference[] {
  const folded = foldText(text).replace(TITLE_RX, (m) => " ".repeat(m.length));
  const out: ParsedReference[] = [];
  ALIAS_RX.lastIndex = 0;
  for (let m = ALIAS_RX.exec(folded); m; m = ALIAS_RX.exec(folded)) {
    const key = aliasKey(m[1]);
    const book = ALIAS_TO_BOOK.get(key);
    if (!book) continue;
    const body = parseBody(folded, m.index + m[0].length);
    if (!body) continue;
    if (STRICT_KEYS.has(key) && !body.hasVerse) continue;
    const spans = body.spans.filter((span) => span.chapter >= 1 && span.chapter <= book.chapters);
    if (spans.length === 0 || spans.length !== body.spans.length) continue;
    out.push({
      bookId: book.book_id,
      spans,
      raw: text.slice(m.index, body.end).trim(),
      index: m.index,
      italianAlias: aliasLanguage(key),
    });
    ALIAS_RX.lastIndex = body.end;
  }
  return out;
}

// ── follow-ups: "dal 9 all'11" after "Zaccaria 9" ──────────────────────────

// "dal 9 all'11 luglio" is a date, not verses.
const NOT_A_MONTH = String.raw`(?!\s*(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|january|february|march|april|may|june|july|august|september|october|november|december)\b)`;

const FOLLOW_UP_PATTERNS: { rx: RegExp; kind: "range" | "single" | "chapter" }[] = [
  { rx: new RegExp(String.raw`\b(?:dal|da|from)\s+(?:(?:verso|versetto|verse|v\.)\s*)?(\d{1,3})\s+(?:al|all'|alla|a|fino al|to|through)\s*(?:(?:verso|versetto|verse)\s*)?(\d{1,3})\b` + NOT_A_MONTH), kind: "range" },
  { rx: /\b(?:versetti|versi|vv\.?|verses)\s*(\d{1,3})\s*(?:-|al|all'|a|to|e|and)\s*(\d{1,3})\b/, kind: "range" },
  { rx: /\b(?:versetto|verso|verse|v\.)\s*(\d{1,3})\b/, kind: "single" },
  { rx: /\b(?:capitolo|chapter)\s+(\d{1,3})\b/, kind: "chapter" },
];

/**
 * A follow-up that names only verses or a chapter ("riportami i versi dal 9 al 11",
 * "e il versetto 12?", "and chapter 10?"), resolved against the last reference
 * of the conversation. Returns null when the text has no such pattern.
 */
export function resolveFollowUpReference(
  text: string,
  previous: ParsedReference | null
): ParsedReference | null {
  if (!previous) return null;
  const folded = foldText(text);
  const book = BOOK_BY_ID.get(previous.bookId);
  const lastChapter = previous.spans[previous.spans.length - 1]?.chapter;
  if (!book || !lastChapter) return null;
  for (const { rx, kind } of FOLLOW_UP_PATTERNS) {
    const m = rx.exec(folded);
    if (!m || m.index === undefined) continue;
    let span: VerseSpan;
    if (kind === "chapter") {
      span = { chapter: Number(m[1]) };
      if (span.chapter > book.chapters) return null;
    } else {
      const start = Number(m[1]);
      const end = kind === "range" ? Number(m[2]) : start;
      if (end < start) return null;
      span = { chapter: lastChapter, start, end };
    }
    return {
      bookId: book.book_id,
      spans: [span],
      raw: text.slice(m.index, m.index + m[0].length),
      index: m.index,
      italianAlias: previous.italianAlias,
    };
  }
  return null;
}

/** The last reference named in a list of messages (newest last). */
export function lastReferenceIn(messages: string[]): ParsedReference | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const refs = parseReferences(messages[i]);
    if (refs.length > 0) return refs[refs.length - 1];
  }
  return null;
}

// ── formatting ──────────────────────────────────────────────────────────────

const CHURCH_SCRIPTURES_BASE = "https://www.churchofjesuschrist.org/study/scriptures";

export function bookName(bookId: string, language: "eng" | "ita"): string {
  const book = BOOK_BY_ID.get(bookId);
  if (!book) return bookId;
  return language === "ita" ? book.name_ita : book.name_eng;
}

/** "Zaccaria 9:9-11", "Alma 32", "Alma 32:21". */
export function spanLabel(bookId: string, span: VerseSpan, language: "eng" | "ita", lastVerse?: number): string {
  const name = bookName(bookId, language);
  if (span.start === undefined) return `${name} ${span.chapter}`;
  const end = span.end ?? lastVerse;
  return end === undefined || end === span.start
    ? `${name} ${span.chapter}:${span.start}${span.end === undefined && end === undefined ? "-" : ""}`
    : `${name} ${span.chapter}:${span.start}-${end}`;
}

/** Chapter URL, with the verse highlight `&id=p9-p11#p9` when verses are given. */
export function verseUrl(
  bookId: string,
  chapter: number,
  language: "eng" | "ita",
  start?: number,
  end?: number
): string {
  const book = BOOK_BY_ID.get(bookId);
  const base = `${CHURCH_SCRIPTURES_BASE}/${book?.volume ?? "scriptures"}/${bookId}/${chapter}?lang=${language}`;
  if (start === undefined) return base;
  const last = end ?? start;
  return `${base}&id=${last === start ? `p${start}` : `p${start}-p${last}`}#p${start}`;
}
