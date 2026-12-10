import { BOOK_BY_ID, bookName } from "@/lib/scripture/books";
import { parseReferences } from "@/lib/scripture/references";
import type { Language } from "@/lib/types";

export interface ScriptureReference {
  volumeSlug: string;
  bookSlug: string;
  chapter: number;
  verseStart?: number;
  verseEnd?: number;
  canonicalBook: string;
  url: string;
}

export interface ScriptureReferenceSelection {
  volumeSlug: string;
  bookSlug: string;
  canonicalBook: string;
  chapters: number[];
  verseStart?: number;
  verseEnd?: number;
  urls: string[];
  wholeBook: boolean;
  /** Content words in the query beyond the reference itself (0 for a bare "Alma 32"). */
  residualWords: number;
}

interface ScriptureBookDef {
  volumeSlug: string;
  bookSlug: string;
  canonicalBook: string;
  maxChapters: number;
  aliases: string[];
}

const CHURCH_SCRIPTURES_BASE =
  "https://www.churchofjesuschrist.org/study/scriptures";

// Aliases of the legacy matcher below, most commonly queried books first. Names,
// chapter counts and volumes come from the shared book data (`@/lib/scripture/books`,
// the rows of scripture_books / scripture_book_names), so they cannot drift from the
// verse tables; the new parser (`@/lib/scripture/references`) reads every alias from there.
const LEGACY_ALIASES: Record<string, string[]> = {
  // ── Book of Mormon ─────────────────────────────────────────────────
  "1-ne": ["1 nefi", "1 nephi", "1 ne", "primo nefi", "first nephi"],
  "2-ne": ["2 nefi", "2 nephi", "2 ne", "secondo nefi", "second nephi"],
  jacob: ["giacobbe", "jacob"],
  enos: ["enos"],
  jarom: ["jarom"],
  omni: ["omni"],
  "w-of-m": ["parole di mormon", "parole mormon", "words of mormon", "w of m"],
  mosiah: ["mosia", "mosiah"],
  alma: ["alma"],
  hel: ["helaman", "hel"],
  "3-ne": ["3 nefi", "3 nephi", "3 ne", "terzo nefi", "third nephi"],
  "4-ne": ["4 nefi", "4 nephi", "4 ne", "quarto nefi", "fourth nephi"],
  morm: ["mormon", "morm"],
  ether: ["ether", "eter", "etere"],
  moro: ["moroni", "moro"],
  // ── Doctrine & Covenants ───────────────────────────────────────────
  dc: ["dottrina e alleanze", "dottrina alleanze", "dottrina & alleanze", "d&a", "dea", "d c", "dc", "doctrine and covenants", "d&c"],
  // ── Pearl of Great Price ───────────────────────────────────────────
  moses: ["mose", "mosè", "moses"],
  abr: ["abrahamo", "abraamo", "abramo", "abraham", "abr"],
  "js-m": ["joseph smith matteo", "joseph smith matthew", "js-m", "js m"],
  "js-h": ["joseph smith storia", "joseph smith history", "js-h", "js h"],
  "a-of-f": ["articoli di fede", "articles of faith", "a of f"],
  // ── Official Declarations (end of the D&C) ───────────────────────
  od: ["dichiarazione ufficiale", "dichiarazioni ufficiali", "official declaration", "official declarations"],
  // ── Old Testament ──────────────────────────────────────────────────
  gen: ["genesi", "genesis", "gen"],
  ex: ["esodo", "exodus", "ex"],
  lev: ["levitico", "leviticus", "lev"],
  num: ["numeri", "numbers", "num"],
  deut: ["deuteronomio", "deuteronomy", "deut"],
  josh: ["giosue", "giosuè", "joshua", "josh"],
  judg: ["giudici", "judges", "judg"],
  ruth: ["rut", "ruth"],
  "1-sam": ["1 samuele", "1 samuel", "primo samuele", "first samuel"],
  "2-sam": ["2 samuele", "2 samuel", "secondo samuele", "second samuel"],
  "1-kgs": ["1 re", "1 kings", "primo re", "first kings"],
  "2-kgs": ["2 re", "2 kings", "secondo re", "second kings"],
  "1-chr": ["1 cronache", "1 chronicles", "primo cronache", "first chronicles"],
  "2-chr": ["2 cronache", "2 chronicles", "secondo cronache", "second chronicles"],
  ezra: ["esdra", "ezra"],
  neh: ["neemia", "nehemiah", "neh"],
  esth: ["ester", "esther", "esth"],
  job: ["giobbe", "job"],
  ps: ["salmi", "salmo", "psalms", "psalm", "ps"],
  prov: ["proverbi", "proverbs", "prov"],
  eccl: ["ecclesiaste", "ecclesiastes", "eccl"],
  song: ["cantico dei cantici", "cantico", "song of solomon", "song"],
  isa: ["isaia", "isaiah", "isa"],
  jer: ["geremia", "jeremiah", "jer"],
  lam: ["lamentazioni", "lamentations", "lam"],
  ezek: ["ezechiele", "ezekiel", "ezek"],
  dan: ["daniele", "daniel", "dan"],
  hosea: ["osea", "hosea"],
  joel: ["gioele", "joel"],
  amos: ["amos"],
  obad: ["abdia", "obadiah", "obad"],
  jonah: ["giona", "jonah"],
  micah: ["michea", "micah"],
  nahum: ["naum", "nahum"],
  hab: ["abacuc", "habakkuk", "hab"],
  zeph: ["sofonia", "zephaniah", "zeph"],
  hag: ["aggeo", "haggai", "hag"],
  zech: ["zaccaria", "zechariah", "zech"],
  mal: ["malachia", "malachi", "mal"],
  // ── New Testament ──────────────────────────────────────────────────
  matt: ["matteo", "matthew", "matt"],
  mark: ["marco", "mark"],
  luke: ["luca", "luke"],
  john: ["giovanni", "john"],
  acts: ["atti", "acts"],
  rom: ["romani", "romans", "rom"],
  "1-cor": ["1 corinzi", "1 corinthians", "primo corinzi", "first corinthians"],
  "2-cor": ["2 corinzi", "2 corinthians", "secondo corinzi", "second corinthians"],
  gal: ["galati", "galatians", "gal"],
  eph: ["efesini", "ephesians", "eph"],
  philip: ["filippesi", "philippians", "philip"],
  col: ["colossesi", "colossians", "col"],
  "1-thes": ["1 tessalonicesi", "1 thessalonians", "primo tessalonicesi", "first thessalonians"],
  "2-thes": ["2 tessalonicesi", "2 thessalonians", "secondo tessalonicesi", "second thessalonians"],
  "1-tim": ["1 timoteo", "1 timothy", "primo timoteo", "first timothy"],
  "2-tim": ["2 timoteo", "2 timothy", "secondo timoteo", "second timothy"],
  titus: ["tito", "titus"],
  philem: ["filemone", "philemon", "philem"],
  heb: ["ebrei", "hebrews", "heb"],
  james: ["giacomo", "james"],
  "1-pet": ["1 pietro", "1 peter", "primo pietro", "first peter"],
  "2-pet": ["2 pietro", "2 peter", "secondo pietro", "second peter"],
  "1-jn": ["1 giovanni", "1 john", "primo giovanni", "first john"],
  "2-jn": ["2 giovanni", "2 john", "secondo giovanni", "second john"],
  "3-jn": ["3 giovanni", "3 john", "terzo giovanni", "third john"],
  jude: ["giuda", "jude"],
  rev: ["apocalisse", "revelation", "rev"],
};

export const SCRIPTURE_BOOKS: ScriptureBookDef[] = Object.entries(LEGACY_ALIASES).map(([bookSlug, aliases]) => {
  const book = BOOK_BY_ID.get(bookSlug)!;
  // canonicalBook: the Italian name, the `book` metadata of the Italian chunks.
  return { volumeSlug: book.volume, bookSlug, canonicalBook: bookName(bookSlug, "ita"), maxChapters: book.chapters, aliases };
});

/**
 * Value of the `book` metadata of this selection's chunks in the given indexed
 * language: the book's name in that language (scripture_book_names), which is the
 * name lds-scraper writes into the chunks. Lets the structured lookup filter
 * Pinecone by book instead of downloading every chunk of that chapter number.
 */
export function bookMetadataName(selection: { bookSlug: string; canonicalBook: string }, language: Language): string {
  return bookName(selection.bookSlug, language);
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s:-]/g, " ")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildUrl(
  volumeSlug: string,
  bookSlug: string,
  chapter: number,
  language: Language
): string {
  return `${CHURCH_SCRIPTURES_BASE}/${volumeSlug}/${bookSlug}/${chapter}?lang=${language}`;
}

function buildVerseHighlightId(verseStart: number, verseEnd?: number): string {
  const end = verseEnd ?? verseStart;
  return verseStart === end ? `p${verseStart}` : `p${verseStart}-p${end}`;
}

export function withVerseHighlight(
  url: string,
  verseStart: number,
  verseEnd?: number
): string {
  const verseId = buildVerseHighlightId(verseStart, verseEnd);
  const scrollTarget = `p${verseStart}`;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("id", verseId);
    parsed.hash = scrollTarget;
    return parsed.toString();
  } catch {
    const hasQuery = url.includes("?");
    return `${url}${hasQuery ? "&" : "?"}id=${verseId}#${scrollTarget}`;
  }
}

function toChapterList(start: number, end: number, maxChapters: number): number[] {
  const a = Math.max(1, Math.min(start, maxChapters));
  const b = Math.max(1, Math.min(end, maxChapters));
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const out: number[] = [];
  for (let c = lo; c <= hi; c += 1) out.push(c);
  return out;
}

function dedupeSorted(nums: number[]): number[] {
  return [...new Set(nums)].sort((a, b) => a - b);
}

function parseChapterExpression(rest: string, maxChapters: number): {
  chapters: number[];
  verseStart?: number;
  verseEnd?: number;
  hasVerse: boolean;
} {
  const cleaned = rest
    .replace(/^.*?\b(capitolo|capitoli|chapter|chapters|cap)\b\s*/i, "")
    .replace(/^(capitolo|capitoli|chapter|chapters|cap)\s+/i, "")
    .replace(/\b(di|del|della|dello|dei|degli|of|in)\s*$/i, "")
    .trim();

  // Example: 2:1-8
  const verseRef = cleaned.match(/^(\d+)\s*[:.]\s*(\d+)(?:\s*[-–]\s*(\d+))?/);
  if (verseRef) {
    const chapter = Number(verseRef[1]);
    const verseStart = Number(verseRef[2]);
    const verseEnd = verseRef[3] ? Number(verseRef[3]) : verseStart;
    return {
      chapters: toChapterList(chapter, chapter, maxChapters),
      verseStart,
      verseEnd,
      hasVerse: true,
    };
  }

  // Example: 2-5
  const rangeRef = cleaned.match(/^(\d+)\s*[-–]\s*(\d+)/);
  if (rangeRef) {
    return {
      chapters: toChapterList(Number(rangeRef[1]), Number(rangeRef[2]), maxChapters),
      hasVerse: false,
    };
  }

  // Example: 2, 3, 5
  const listRef = cleaned.match(/^(\d+(?:\s*,\s*\d+)+)/);
  if (listRef) {
    const chapters = listRef[1]
      .split(",")
      .map((n) => Number(n.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= maxChapters);
    return {
      chapters: dedupeSorted(chapters),
      hasVerse: false,
    };
  }

  // Example: 2 3 4 5 6
  const spacedListRef = cleaned.match(/^(\d+(?:\s+\d+)+)\b/);
  if (spacedListRef) {
    const chapters = spacedListRef[1]
      .trim()
      .split(/\s+/)
      .map((n) => Number(n.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= maxChapters);
    return {
      chapters: dedupeSorted(chapters),
      hasVerse: false,
    };
  }

  // Example: 2
  const singleRef = cleaned.match(/^(\d+)/);
  if (singleRef) {
    const ch = Number(singleRef[1]);
    return {
      chapters: toChapterList(ch, ch, maxChapters),
      hasVerse: false,
    };
  }

  return { chapters: [], hasVerse: false };
}

function isWholeBookIntentForBook(query: string, canonicalBook: string): boolean {
  const normalized = normalize(query);
  const book = normalize(canonicalBook);
  // Only an explicit "whole book" request; "Book of Mormon" / "Libro di Mormon" is a title, not a request.
  const explicit = /\b(intero|intera|whole|entire|full book)\b|tutto il libro|tutta la/.test(normalized);
  return explicit && normalized.includes(book);
}

// Longest alias first, so "1 john" / "joseph smith matteo" win over "john" / "matteo".
const ALIAS_MATCHERS = SCRIPTURE_BOOKS.flatMap((book) =>
  book.aliases.map((alias) => {
    const aliasPattern = escapeRegExp(normalize(alias));
    return { book, len: aliasPattern.length, rx: new RegExp(`(?:^|\\s)${aliasPattern}(?=\\s|$)`) };
  })
).sort((a, b) => b.len - a.len);

// Words that carry no topic beyond "this passage" (see countResidualWords).
const FILLER_WORDS = new Set(
  "cosa insegna insegnamenti dice what does teach teaches about capitolo capitoli chapter chapters spiega spiegami explain riassumi riassunto summary significa mean means meaning tell dimmi parlami della dello degli delle nella nello sul sulla come quali quale with that this from read leggi versetto versetti verse verses verso passage passo".split(" ")
);

// Words of the query outside the reference itself ("Alma 32 e la fede come seme" -> 2: fede, seme).
function countResidualWords(normalized: string, start: number, end: number): number {
  return (normalized.slice(0, start) + " " + normalized.slice(end))
    .split(" ")
    .filter((w) => w.length > 3 && !/\d/.test(w) && !FILLER_WORDS.has(w)).length;
}

/**
 * The first scripture reference in `query`. A reference with verses is read by
 * the punctuation-aware parser (`@/lib/scripture/references`: "Zaccaria 9,9-11",
 * "Zac 9.9-11", "Alma 32:21,27", "JS—S 1:15-17"); chapters, whole books and
 * free-form requests keep the legacy matcher below.
 */
export function parseScriptureSelection(
  query: string,
  language: Language
): ScriptureReferenceSelection | null {
  const [ref] = parseReferences(query);
  const book = ref && ref.spans.some((span) => span.start !== undefined)
    ? SCRIPTURE_BOOKS.find((candidate) => candidate.bookSlug === ref.bookId)
    : undefined;
  if (!ref || !book) return parseLegacySelection(query, language);

  const chapters = [...new Set(ref.spans.map((span) => span.chapter))];
  // One chapter: the verse range covering every listed verse ("21,27" -> 21-27).
  // Across chapters ("32:21-33:5"): whole chapters; the exact verses come from get_verses.
  const verseStart = chapters.length === 1 ? Math.min(...ref.spans.map((span) => span.start ?? 1)) : undefined;
  const verseEnd = chapters.length === 1 && ref.spans.every((span) => span.end !== undefined)
    ? Math.max(...ref.spans.map((span) => span.end!))
    : undefined;
  return {
    volumeSlug: book.volumeSlug,
    bookSlug: book.bookSlug,
    canonicalBook: book.canonicalBook,
    chapters,
    verseStart,
    verseEnd,
    urls: chapters.map((chapter, i) => {
      const chapterUrl = buildUrl(book.volumeSlug, book.bookSlug, chapter, language);
      return i === 0 && verseStart !== undefined ? withVerseHighlight(chapterUrl, verseStart, verseEnd) : chapterUrl;
    }),
    wholeBook: false,
    residualWords: countResidualWords(
      normalize(`${query.slice(0, ref.index)} ${query.slice(ref.index + ref.raw.length)}`),
      0,
      0
    ),
  };
}

function parseLegacySelection(
  query: string,
  language: Language
): ScriptureReferenceSelection | null {
  // "Book of Mormon" / "Libro di Mormon" is a title, not a reference to the book of Mormon.
  const normalized = normalize(query).replace(/\b(book of mormon|libro di mormon)\b/g, " ");

  for (const { book, rx: aliasRx } of ALIAS_MATCHERS) {
    const m = normalized.match(aliasRx);
    if (!m || m.index === undefined) continue;

    const afterAlias = normalized.slice(m.index + m[0].length).trim();
    const beforeAlias = normalized.slice(0, m.index).trim();
    const parsedAfter = parseChapterExpression(afterAlias, book.maxChapters);
    const parsedBefore = parseChapterExpression(beforeAlias, book.maxChapters);
    const parsed = parsedAfter.chapters.length > 0 || parsedAfter.hasVerse
      ? parsedAfter
      : parsedBefore;

    const wholeBook =
      parsed.chapters.length === 0 && isWholeBookIntentForBook(query, book.canonicalBook);
    const chapters = wholeBook
      ? toChapterList(1, book.maxChapters, book.maxChapters)
      : parsed.chapters;

    if (chapters.length === 0) {
      continue;
    }

    return {
      volumeSlug: book.volumeSlug,
      bookSlug: book.bookSlug,
      canonicalBook: book.canonicalBook,
      chapters,
      verseStart: parsed.verseStart,
      verseEnd: parsed.verseEnd,
      urls: chapters.map((chapter) => {
        const chapterUrl = buildUrl(book.volumeSlug, book.bookSlug, chapter, language);
        if (
          parsed.verseStart !== undefined &&
          chapter === chapters[0]
        ) {
          return withVerseHighlight(chapterUrl, parsed.verseStart, parsed.verseEnd);
        }
        return chapterUrl;
      }),
      wholeBook,
      residualWords: countResidualWords(normalized, m.index, m.index + m[0].length),
    };
  }

  return null;
}

export function parseScriptureReference(
  query: string,
  language: Language
): ScriptureReference | null {
  const selection = parseScriptureSelection(query, language);
  if (!selection || selection.chapters.length === 0) return null;

  return {
    volumeSlug: selection.volumeSlug,
    bookSlug: selection.bookSlug,
    chapter: selection.chapters[0],
    verseStart: selection.verseStart,
    verseEnd: selection.verseEnd,
    canonicalBook: selection.canonicalBook,
    url: selection.urls[0],
  };
}

export function isWholeChapterIntent(query: string): boolean {
  const normalized = normalize(query);
  const chapterSignals = [
    "cosa insegna",
    "insegna",
    "insegnamenti",
    "cosa dice",
    "che cosa dice",
    "cosa possiamo imparare",
    "cosa impariamo",
    "lezione",
    "lezioni",
    "messaggio",
    "messaggio principale",
    "spunti",
    "principi",
    "cosa significa",
    "significato",
    "di cosa parla",
    "riassumi",
    "riassunto",
    "spiega",
    "spiegami",
    "teach",
    "teaches",
    "what does",
    "what do we learn",
    "what can we learn",
    "lessons",
    "main message",
    "key message",
    "principles",
    "insights",
    "explain",
    "explain what",
    "overview",
    "what is",
    "summary",
    "tema",
    "meaning",
  ];
  return chapterSignals.some((signal) => normalized.includes(signal));
}
