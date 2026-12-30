import { embedQueries, embedQuery } from "./embedder";
import { INDEXED_LANGUAGES } from "@/lib/types";
import type { SourceChunk, SourceType, Language, LessonLanguage } from "@/lib/types";
import {
  parseScriptureSelection,
  bookMetadataName,
  withVerseHighlight,
} from "./scripture-reference";
import { rerankChunks } from "./reranker";
import { generateQueryVariants } from "./query-expansion";
import { getCorpusLanguageName } from "./language-routing";
import {
  isRerankEnabled,
  isDiversityEnabled,
  isMultiQueryEnabled,
} from "./flags";
import { queryVectors, fetchVectors, fetchVectorsByPrefix, type EqFilter } from "./vector-store";

function enrichScriptureUrl(
  url: string | undefined,
  verse: string | undefined,
  source: SourceType
): string | undefined {
  if (!url || !verse || source !== "scriptures") return url;
  const bounds = parseVerseBounds(verse);
  if (!bounds) return url;
  return withVerseHighlight(url, bounds.start, bounds.end);
}

// The scraped text keeps a space where a footnote marker was cut out before
// punctuation ("un seme .", "nel vostro cuore ,"). Drop spaces before a single
// , . ; : ! ? that ends a word; ellipses ("...") and decimals are left alone.
export function tidySourceText(text: string): string {
  return text.replace(/(?<=[\p{L}\p{N}»"”’)\]])[  ]+(?=[,.;:!?](?!\.)(?:[\s"”’»)]|$))/gu, "");
}

function toChunk(
  source: SourceType,
  language: LessonLanguage,
  match: {
    id: string;
    score?: number;
    metadata?: Record<string, unknown>;
  }
): SourceChunk {
  const rawUrl = match.metadata?.url as string | undefined;
  const verse = match.metadata?.verse as string | undefined;
  return {
    id: match.id,
    text: tidySourceText((match.metadata?.text ?? "") as string),
    source,
    score: match.score ?? 0,
    language,
    book: match.metadata?.book as string | undefined,
    chapter: match.metadata?.chapter as number | undefined,
    verse,
    speaker: match.metadata?.speaker as string | undefined,
    title: match.metadata?.title as string | undefined,
    date: match.metadata?.date as string | undefined,
    section: match.metadata?.section as string | undefined,
    url: enrichScriptureUrl(rawUrl, verse, source),
    relatedIds: (match.metadata?.related_ids as string[] | undefined) ?? undefined,
    summary: (match.metadata?.summary as string | undefined) || undefined,
    topics: (match.metadata?.topics as string[] | undefined) ?? undefined,
    entities: toEntities(match.metadata),
    references: (match.metadata?.references as string[] | undefined) ?? undefined,
    authority: (match.metadata?.authority_level as string | undefined) ?? undefined,
    verseNotes: byVerse(match.metadata?.verse_notes, ": ", "; "),
    citedInTalks: byVerse(match.metadata?.cited_in_talks, " | "),
  };
}

// Vector metadata is flat: per-verse lists are stored as strings "4: James 1:5; Moroni 7:9" (verse_notes,
// one per verse) or "11 | Title | Speaker | 2015-10" (cited_in_talks, one per talk). Back to { verse: [...] }.
export function byVerse(lines: unknown, sep: string, itemSep?: string): Record<string, string[]> | undefined {
  if (!Array.isArray(lines) || lines.length === 0) return undefined;
  const out: Record<string, string[]> = {};
  for (const line of lines as string[]) {
    const at = line.indexOf(sep);
    if (at < 0) continue;
    const rest = line.slice(at + sep.length);
    (out[line.slice(0, at)] ??= []).push(...(itemSep ? rest.split(itemSep) : [rest]));
  }
  return out;
}

function toEntities(
  metadata?: Record<string, unknown>
): SourceChunk["entities"] | undefined {
  if (!metadata) return undefined;
  const people = metadata.entities_people as string[] | undefined;
  const places = metadata.entities_places as string[] | undefined;
  const doctrines = metadata.entities_doctrines as string[] | undefined;
  if (!people && !places && !doctrines) return undefined;
  return { people, places, doctrines };
}

function parseVerseStart(verse?: string): number {
  if (!verse) return Number.POSITIVE_INFINITY;
  const m = verse.match(/\d+/);
  return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
}

function parseVerseBounds(verse?: string): { start: number; end: number } | null {
  if (!verse) return null;
  const m = verse.match(/(\d+)(?:\s*[-–]\s*(\d+))?/);
  if (!m) return null;

  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : start;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;

  return {
    start: Math.min(start, end),
    end: Math.max(start, end),
  };
}

function orderRetrievalLanguages(answerLanguage: Language): Language[] {
  return [
    answerLanguage,
    ...INDEXED_LANGUAGES.filter((language) => language !== answerLanguage),
  ];
}

function tokenizeForBoost(value: string): string[] {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2);
}

// Small lexical boost when the query's terms overlap a chunk's enriched topics /
// entities. Refines ordering among semantically-close candidates without
// overriding the vector score. Capped so it can't dominate relevance.
function topicEntityBoost(queryTokens: Set<string>, chunk: SourceChunk): number {
  const terms = [
    ...(chunk.topics ?? []),
    ...(chunk.entities?.doctrines ?? []),
    ...(chunk.entities?.people ?? []),
    ...(chunk.entities?.places ?? []),
  ];
  if (terms.length === 0) return 0;
  let hits = 0;
  for (const term of terms) {
    if (tokenizeForBoost(term).some((token) => queryTokens.has(token))) hits += 1;
  }
  return Math.min(0.04, hits * 0.01);
}

function mergeChunks(chunks: SourceChunk[]): SourceChunk[] {
  return chunks.filter(
    (chunk, idx, arr) => arr.findIndex((candidate) => candidate.id === chunk.id) === idx
  );
}

// Besides the scriptures, these namespaces hold some official Italian translations
// (Teachings of Presidents; the Family Proclamation and The Living Christ). They are
// partly English-only, so an Italian turn queries both languages and keeps the Italian
// text of a document whenever it came back.
const TRANSLATED_SOURCES = new Set<SourceType>(["gospel_teachings", "gospel_topics"]);

export function preferTranslation(chunks: SourceChunk[], language: Language): SourceChunk[] {
  // Same document in both languages = same id minus the language and the `:cN:vN` suffix.
  const docKey = (c: SourceChunk) => c.id.replace(/^(\w+):(eng|ita):/, "$1:").replace(/:c\d+:v\d+$/, "");
  const translated = new Set(
    chunks.filter((c) => TRANSLATED_SOURCES.has(c.source) && c.language === language).map(docKey)
  );
  return chunks.filter(
    (c) => !TRANSLATED_SOURCES.has(c.source) || c.language === language || !translated.has(docKey(c))
  );
}

// How many translated handbook chunks the reranker gets, whatever topK is. Vector order alone is not enough: for
// "¿Qué es un consejo de membresía y cuándo es necesario?" section 32.6.1, the best one, is 22nd.
const TRANSLATED_HANDBOOK_CANDIDATES = 50;

/**
 * The General Handbook is also in Italian and Spanish, the other `handbook` manuals only in English. When its
 * translation was found, drop the English one, and the chapters of the "Selections" (an extract of the same
 * handbook, with the same chapter numbers) that came back translated. Nothing translated: all the English stays.
 */
export function preferTranslatedHandbook(chunks: SourceChunk[]): SourceChunk[] {
  // handbook:ita:manual:general-handbook:26-temple-recommends:c17:v1
  const manual = (c: SourceChunk) => c.id.split(":")[3];
  const chapter = (c: SourceChunk) => parseInt(c.id.split(":")[4], 10);
  const translated = new Set(
    chunks.filter((c) => manual(c) === "general-handbook" && c.language !== "eng").map(chapter)
  );
  if (translated.size === 0) return chunks;
  return chunks.filter(
    (c) =>
      c.language !== "eng" ||
      (manual(c) !== "general-handbook" && !(manual(c) === "general-handbook-selections" && translated.has(chapter(c))))
  );
}

/** Keep non-scripture chunks plus scriptures in the requested indexed language. */
export function filterScripturesByLanguage(
  chunks: SourceChunk[],
  language: Language
): SourceChunk[] {
  return chunks.filter(
    (chunk) => chunk.source !== "scriptures" || chunk.language === language
  );
}

function sortRetrievedChunks(chunks: SourceChunk[], preferredLanguage: Language): SourceChunk[] {
  return chunks.sort((a, b) => {
    const scoreDelta = b.score - a.score;
    if (Math.abs(scoreDelta) > 0.01) return scoreDelta;
    if (a.language === preferredLanguage && b.language !== preferredLanguage) return -1;
    if (b.language === preferredLanguage && a.language !== preferredLanguage) return 1;
    return scoreDelta;
  });
}

// Diversity caps applied within the returned top-k so one namespace or one
// talk/chapter cannot crowd out complementary evidence. Chunks over a cap are
// not dropped — they spill to the end so the caller's slice can still backfill
// if the caps would otherwise leave the top-k short.
const MAX_PER_SOURCE = 6;
const MAX_PER_TITLE = 3;

function diversify(sorted: SourceChunk[], limit: number): SourceChunk[] {
  const perSource = new Map<SourceType, number>();
  const perTitle = new Map<string, number>();
  const picked: SourceChunk[] = [];
  const overflow: SourceChunk[] = [];

  for (const chunk of sorted) {
    const sourceCount = perSource.get(chunk.source) ?? 0;
    const titleKey = chunk.title ?? chunk.book ?? chunk.id;
    const titleCount = perTitle.get(titleKey) ?? 0;

    if (picked.length < limit && sourceCount < MAX_PER_SOURCE && titleCount < MAX_PER_TITLE) {
      picked.push(chunk);
      perSource.set(chunk.source, sourceCount + 1);
      perTitle.set(titleKey, titleCount + 1);
    } else {
      overflow.push(chunk);
    }
  }

  return [...picked, ...overflow];
}

function verseOverlaps(
  verse: string | undefined,
  requestedStart: number,
  requestedEnd: number
): boolean {
  const bounds = parseVerseBounds(verse);
  if (!bounds) return false;
  return bounds.start <= requestedEnd && requestedStart <= bounds.end;
}

function maybeScripturePath(url: string | undefined): string {
  return (url ?? "").toLowerCase();
}

// Exact book match only: the chunk id encodes the language-invariant book slug as its
// 3rd segment (`scriptures:<lang>:<bookSlug>:<chapter>:…`), the same slug
// parseScriptureSelection yields; the URL path is the fallback. (Chapter is already
// constrained by the vector metadata filter at every call site.) There is deliberately
// no display-name fallback: comparing 2-letter prefixes made "Marco" match "Malachia".
export function isRequestedScriptureChunk(
  chunk: SourceChunk,
  volumeSlug: string,
  bookSlug: string,
  chapter: number
): boolean {
  if (chunk.id.split(":")[2] === bookSlug) return true;
  const path = maybeScripturePath(chunk.url);
  return (
    path.includes(`/study/scriptures/${volumeSlug}/${bookSlug}/${chapter}`) ||
    path.includes(`/scriptures/${volumeSlug}/${bookSlug}/${chapter}`)
  );
}

async function retrieveWholeChapterChunks(
  query: string,
  language: Language
): Promise<SourceChunk[]> {
  const selection = parseScriptureSelection(query, language);
  if (!selection || selection.verseStart !== undefined) {
    return [];
  }

  // Any chapter-level reference ("Alma 32", "2 Nephi 2") should retrieve that
  // exact chapter structurally — not lean on semantic similarity, which surfaces
  // neighboring chapters and mixes in the other indexed language.
  const limitedChapters = selection.wholeBook
    ? selection.chapters.slice(0, 12)
    : selection.chapters.slice(0, 20);

  const chapterResults = await Promise.all(
    limitedChapters.map(async (chapter, chapterIndex) => {
      const [vector] = await Promise.all([embedQuery(`${query} ${chapter}`)]);

      // Filter by language + chapter + the book's name in that language (`book` metadata,
      // see bookMetadataName), so the index returns only this book's chunks (at most 29 per
      // chapter) instead of the ~280 chunks that share a chapter number across all books.
      // The slug post-filter below stays as a safety net.
      const chapterMatches = await queryVectors("scriptures", vector, 40, {
        language: { $eq: language },
        chapter: { $eq: chapter },
        book: { $eq: bookMetadataName(selection, language) },
      });

      const chapterUrl = selection.urls[chapterIndex];

      return chapterMatches
        .map((match) => toChunk("scriptures", language, match))
        .filter((chunk) => {
          return isRequestedScriptureChunk(
            chunk,
            selection.volumeSlug,
            selection.bookSlug,
            chapter
          );
        })
        .sort((a, b) => parseVerseStart(a.verse) - parseVerseStart(b.verse))
        .map((chunk, i) => ({
          ...chunk,
          // Keep requested chapters on top in chapter order.
          score: Math.max(chunk.score, 0.995 - chapterIndex * 0.01 - i * 0.0005),
          url: chunk.url ?? chapterUrl,
        }));
    })
  );

  return chapterResults.flat();
}

async function retrievePreferredLanguage(
  fn: (query: string, language: Language) => Promise<SourceChunk[]>,
  query: string,
  languages: Language[]
): Promise<SourceChunk[]> {
  // Try languages in preference order (answer language first); return the first
  // non-empty result so an English question yields English scripture.
  for (const language of languages) {
    const chunks = await fn(query, language);
    if (chunks.length > 0) return chunks;
  }
  return [];
}

async function retrieveSpecificVerseChunks(
  query: string,
  language: Language
): Promise<SourceChunk[]> {
  const selection = parseScriptureSelection(query, language);
  if (!selection || selection.verseStart === undefined || selection.chapters.length !== 1) {
    return [];
  }

  const chapter = selection.chapters[0];
  const requestedStart = selection.verseStart;
  const requestedEnd = selection.verseEnd ?? selection.verseStart;
  // Embed the user's reference (already in the index language) rather than the
  // Italian canonicalBook, so ranking favors the requested book's verses.
  const referenceQuery = `${query} ${chapter}:${requestedStart}-${requestedEnd}`;
  const [vector] = await Promise.all([embedQuery(referenceQuery)]);
  // Language + chapter + book name in that language (see retrieveWholeChapterChunks);
  // the slug post-filter (isRequestedScriptureChunk) stays as a safety net.
  const matches = await queryVectors("scriptures", vector, 40, {
    language: { $eq: language },
    chapter: { $eq: chapter },
    book: { $eq: bookMetadataName(selection, language) },
  });

  const chapterUrl = selection.urls[0]; // already has verse highlight from parseScriptureSelection
  const filtered = matches
    .map((match) => toChunk("scriptures", language, match))
    .filter((chunk) => {
      if (
        !isRequestedScriptureChunk(
          chunk,
          selection.volumeSlug,
          selection.bookSlug,
          chapter
        )
      ) {
        return false;
      }
      return verseOverlaps(chunk.verse, requestedStart, requestedEnd);
    })
    .sort((a, b) => parseVerseStart(a.verse) - parseVerseStart(b.verse))
    .map((chunk, i) => ({
      ...chunk,
      score: Math.max(chunk.score, 0.999 - i * 0.0005),
      url: chunk.url
        ? withVerseHighlight(chunk.url, requestedStart, requestedEnd)
        : chapterUrl,
    }));

  return filtered;
}

export interface RetrieveOptions {
  /** Override RAG_RERANK for this call (eval A/B). Defaults to the env flag. */
  rerank?: boolean;
  /** Override RAG_MMR for this call. Defaults to the env flag. */
  diversity?: boolean;
  /** Override RAG_MULTI_QUERY for this call. Defaults to the env flag. */
  multiQuery?: boolean;
  /** Restrict scripture chunks to this indexed prompt language. */
  scriptureLanguage?: Language;
  /** The question's language and the query in it: the General Handbook is searched with these too. */
  original?: { language: LessonLanguage; query: string };
  /**
   * Own-topic reference queries only: how many structured passage chunks stay pinned on top of the
   * semantic results. Defaults to topK/2; lookup_scripture_passage passes topK so the passage is whole.
   */
  pinnedLimit?: number;
}

export async function retrieve(
  query: string,
  sources: SourceType[],
  language: Language,
  topK = 20,
  options: RetrieveOptions = {}
): Promise<SourceChunk[]> {
  // Rerank the candidate pool when enabled. In production the query reaching the
  // cross-encoder is already translated into the index language (see route.ts
  // language routing), so there is no per-input-language quality split to gate on.
  const useRerank = options.rerank ?? isRerankEnabled();
  const useDiversity = options.diversity ?? isDiversityEnabled();
  const useMultiQuery = options.multiQuery ?? isMultiQueryEnabled();
  const scriptureLanguage = options.scriptureLanguage ?? language;

  const scriptureRetrievalLanguages = options.scriptureLanguage
    ? [scriptureLanguage]
    : orderRetrievalLanguages(scriptureLanguage);
  const scriptureSelection = parseScriptureSelection(query, scriptureLanguage);
  // Scriptures are bilingual (eng+ita) in the index. Prefer the answer language:
  // use it if it has the passage, and only fall back to another language if empty.
  const verseChunks = sources.includes("scriptures")
    ? await retrievePreferredLanguage(retrieveSpecificVerseChunks, query, scriptureRetrievalLanguages)
    : [];
  const chapterChunks = sources.includes("scriptures")
    ? await retrievePreferredLanguage(retrieveWholeChapterChunks, query, scriptureRetrievalLanguages)
    : [];

  // A bare reference ("Alma 32", "John 3:16") is answered structurally. When the query also
  // carries its own topic ("Alma 32 e la fede nelle difficoltà"), the structured passage is
  // ADDED to the semantic search below instead of replacing it.
  const structured = verseChunks.length > 0 ? verseChunks : chapterChunks;
  const hasOwnTopic = (scriptureSelection?.residualWords ?? 0) >= 3;

  if (scriptureSelection && structured.length > 0 && !hasOwnTopic) {
    const limit = verseChunks.length > 0
      ? Math.max(topK, Math.min(48, verseChunks.length))
      : Math.max(topK, Math.min(topK * 2, chapterChunks.length));
    return structured.slice(0, limit);
  }

  // Multi-query expansion: fan a few phrasings (canonical LDS wording + plainer
  // rewording) across the namespaces and merge, lifting recall before rerank.
  const queries = useMultiQuery
    ? [query, ...(await generateQueryVariants(query, getCorpusLanguageName(language)))]
    : [query];
  const original =
    options.original && options.original.language !== "eng" && sources.includes("handbook") ? options.original : null;
  const vectors = await embedQueries(original ? [...queries, original.query] : queries);
  const originalVector = original && vectors.pop()!;

  // Query all variants × selected namespaces in parallel. Scriptures are bilingual
  // (the turn's locked scripture language); TRANSLATED_SOURCES also in that language
  // when it differs from the index language. Study Helps is English-only, regardless
  // of the index language used for the query.
  const search = async (source: SourceType, vector: number[], sourceLanguage: LessonLanguage, limit = topK) =>
    (await queryVectors(source, vector, limit, { language: { $eq: sourceLanguage } })).map((match) =>
      toChunk(source, sourceLanguage, match)
    );
  const [translated, ...results] = await Promise.all([
    // An extra on top of the English handbook: if it fails, the search goes on without it.
    original && originalVector
      ? search("handbook", originalVector, original.language, useRerank ? TRANSLATED_HANDBOOK_CANDIDATES : topK).catch((error): SourceChunk[] => {
          console.error(`Handbook search in ${original.language} failed; keeping the English handbook`, error);
          return [];
        })
      : [],
    ...vectors.flatMap((vector) =>
      sources.flatMap((source) => {
        const languages =
          source === "scriptures"
            ? [scriptureLanguage]
            : source === "study_helps"
              ? ["eng" as const]
              : TRANSLATED_SOURCES.has(source)
                ? [...new Set([scriptureLanguage, language])]
                : [language];
        return languages.map((sourceLanguage) => search(source, vector, sourceLanguage));
      })
    ),
  ]);

  const withHandbook = (handbook: SourceChunk[]) =>
    preferTranslatedHandbook(preferTranslation(mergeChunks([...results.flat(), ...handbook]), scriptureLanguage));
  const deduped = withHandbook(translated);

  // Cross-encoder rerank (flag-gated): scores every candidate against the query
  // directly, calibrating relevance across namespaces/languages. Primary sort
  // signal when enabled; the topic/entity boost below is a small secondary nudge.
  // The translated handbook is scored against the question in its own language.
  const inOriginal = (c: SourceChunk) => c.source === "handbook" && c.language === original?.language;
  let reranked = deduped;
  if (useRerank && deduped.length > 1) {
    const [others, handbook] = await Promise.all([
      rerankChunks(query, deduped.filter((c) => !inOriginal(c))),
      rerankChunks(original?.query ?? query, deduped.filter(inOriginal)),
    ]);
    // Reranker and vector scores are on different scales: if one request failed, use neither, as with rerank off.
    reranked = others && handbook ? [...others, ...handbook] : withHandbook(translated.slice(0, topK));
  }

  // Light lexical nudge: bump chunks whose enriched topics/entities match query terms.
  const queryTokens = new Set(tokenizeForBoost(query));
  const boosted = reranked.map((chunk) => {
    const boost = topicEntityBoost(queryTokens, chunk);
    return boost > 0 ? { ...chunk, score: Math.min(0.999, chunk.score + boost) } : chunk;
  });

  // Sort by score descending; optionally apply per-source/per-title diversity
  // caps so one namespace or talk cannot dominate the returned top-k.
  const sorted = sortRetrievedChunks(boosted, language);
  const diversified = useDiversity ? diversify(sorted, topK) : sorted;
  // Structured passage chunks (own-topic reference queries only) stay on top, ahead of the
  // reranked semantic results, which fill the rest.
  const pinned = structured.slice(0, options.pinnedLimit ?? Math.floor(topK / 2));
  const pinnedIds = new Set(pinned.map((c) => c.id));
  return [...pinned, ...diversified.filter((c) => !pinnedIds.has(c.id))].slice(0, Math.max(topK, pinned.length));
}

export async function retrieveConferenceCandidates(
  queries: string[],
  language: Language,
  topK = 20,
  /** Extra metadata filter, e.g. { speaker_name: { $eq: "Thomas S. Monson" }, year: { $eq: 2016 } }. */
  filter: EqFilter = {}
): Promise<SourceChunk[]> {
  const candidates = queries.filter((query) => query.trim().length > 0);
  if (candidates.length === 0) return [];

  const vectors = await embedQueries(candidates);

  // The conference namespace is English-only: one query per candidate, in the index language.
  const candidateResults = await Promise.all(
    vectors.map((vector) =>
      queryVectors("conference", vector, topK, { language: { $eq: language }, ...filter }).then((matches) =>
        matches.map((match): SourceChunk => toChunk("conference", language, match))
      )
    )
  );

  return mergeChunks(candidateResults.flat());
}

// A conference talk is fully identified by its chunk-id prefix
// `conference:<lang>:<year>:<session>:<slug>` (chunks add `:c<n>:v<n>`).
export function conferenceTalkKey(chunkId: string): string {
  return chunkId.split(":").slice(0, 5).join(":");
}

// Sort key for a talk's chunks: `:c<chapter>:v<verse>` → reading order.
function conferenceChunkOrder(chunkId: string): number {
  const m = chunkId.match(/:c(\d+):v(\d+)$/);
  return m ? Number(m[1]) * 1000 + Number(m[2]) : Number.MAX_SAFE_INTEGER;
}

/**
 * Fetch the COMPLETE set of chunks for a single conference talk, identified by
 * its id prefix (see {@link conferenceTalkKey}), in reading order. Used to turn
 * a semantic title match into a deterministic, whole-talk result — instead of
 * whatever partial slice semantic search happened to surface. Prefix listing is
 * authoritative (it enumerates exactly that talk's vectors), so the talk is
 * returned complete and in order.
 */
export async function fetchConferenceTalkChunks(
  talkKey: string,
  fallbackLanguage: Language
): Promise<SourceChunk[]> {
  // safety cap: talks are ~7 chunks
  const records = await fetchVectorsByPrefix("conference", `${talkKey}:`, 200);

  return records
    .sort((a, b) => conferenceChunkOrder(a.id) - conferenceChunkOrder(b.id))
    .map((rec, i) => {
      const language = ((rec.metadata?.language as string) ?? fallbackLanguage) as Language;
      // High, descending scores keep the talk on top and in reading order.
      return toChunk("conference", language, {
        id: rec.id,
        score: 0.99 - i * 0.0005,
        metadata: rec.metadata,
      });
    });
}

// Fixed score for graph-related context (below a directly-matched passage, so
// these read as supporting cross-references rather than primary hits).
const RELATED_CHUNK_SCORE = 0.55;

/**
 * Fetch related chunks by id (the cross-reference graph projection stored in
 * `related_ids`). Ids encode their namespace as the first segment
 * (`scriptures:…`, `study_helps:…`), so we group and fetch per namespace.
 * Used to expand a scripture passage with its footnote/topic cross-references
 * and study-help entries for fuller, scholar-grade context.
 */
export async function fetchRelatedChunks(
  ids: string[],
  fallbackLanguage: Language
): Promise<SourceChunk[]> {
  if (ids.length === 0) return [];

  const byNamespace = new Map<string, string[]>();
  for (const id of ids) {
    const namespace = id.split(":")[0];
    if (!namespace) continue;
    (byNamespace.get(namespace) ?? byNamespace.set(namespace, []).get(namespace)!).push(id);
  }

  const groups = await Promise.all(
    [...byNamespace.entries()].map(async ([namespace, nsIds]) => {
      try {
        const records = await fetchVectors(namespace, nsIds);
        return records.map((rec) => {
          const language = ((rec.metadata?.language as string) ?? fallbackLanguage) as Language;
          return toChunk(namespace as SourceType, language, {
            id: rec.id,
            score: RELATED_CHUNK_SCORE,
            metadata: rec.metadata,
          });
        });
      } catch {
        return [] as SourceChunk[];
      }
    })
  );

  return groups.flat();
}

/**
 * Resolve scripture cross-references whose exact localized id is absent because
 * the target language chunked the same verses into different ranges (e.g. an
 * English `scriptures:eng:jacob:4:1-5` has no `scriptures:ita:jacob:4:1-5`).
 * Resolve by canonical slug + chapter: list that chapter's chunks in the target
 * language by id prefix, then keep the ones whose verse range overlaps the
 * requested range. No translation — pure id/metadata matching.
 *
 * Input ids are already in the target language (`scriptures:<language>:<slug>:<chapter>:<verses>:…`).
 */
export async function fetchLocalizedScriptureRefs(
  ids: string[],
  language: Language
): Promise<SourceChunk[]> {
  if (ids.length === 0) return [];

  // Group requested verse ranges by `<slug>:<chapter>` so each chapter is listed once.
  const byChapter = new Map<string, Array<{ start: number; end: number }>>();
  for (const id of ids) {
    const p = id.split(":"); // scriptures:lang:slug:chapter:verseRange:v1
    if (p[0] !== "scriptures" || p.length < 5) continue;
    const bounds = parseVerseBounds(p[4]);
    if (!bounds) continue;
    const key = `${p[2]}:${p[3]}`;
    (byChapter.get(key) ?? byChapter.set(key, []).get(key)!).push(bounds);
  }

  const groups = await Promise.all(
    [...byChapter.entries()].map(async ([key, ranges]) => {
      try {
        // safety cap per chapter
        const records = await fetchVectorsByPrefix("scriptures", `scriptures:${language}:${key}:`, 60);
        return records
          .map((rec) =>
            toChunk("scriptures", (rec.metadata?.language as Language) ?? language, {
              id: rec.id,
              score: RELATED_CHUNK_SCORE,
              metadata: rec.metadata,
            })
          )
          .filter((chunk) => ranges.some((r) => verseOverlaps(chunk.verse, r.start, r.end)));
      } catch {
        return [] as SourceChunk[];
      }
    })
  );
  return groups.flat();
}
