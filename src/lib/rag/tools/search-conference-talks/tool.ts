import { tool } from "ai";
import { z } from "zod";
import {
  retrieveConferenceCandidates,
  fetchConferenceTalkChunks,
  conferenceTalkKey,
} from "@/lib/rag/retriever";
import type { EqFilter } from "@/lib/rag/vector-store";
import {
  getToolResultFromCache,
  setToolResultInCache,
  toolResultCacheKey,
} from "@/lib/rag/cache";
import type { ChatProgressData, Language, SourceChunk } from "@/lib/types";
import { toToolChunk, uniqueById, uniqueStrings } from "../shared/chunk-formatting";
import { normalizeForMatch } from "../shared/text-normalize";
import type { RagToolContext } from "../shared/tool-context";
import {
  inferSpeakerFromQuery,
  inferTitleFromQuery,
  inferYearFromQuery,
} from "./query-inference";
import {
  buildSpeakerMatcher,
  buildYearMatcher,
  hasConfirmedTitleEvidence,
  hasExactTitleEvidence,
  titleMatchesRequested,
} from "./matching";

const inputSchema = z.object({
  query: z.string().min(1).describe("The thematic query to search conference talks for"),
  title: z.string().optional().describe("Optional exact or near-exact talk title"),
  speaker: z
    .string()
    .optional()
    .describe("Optional speaker filter, e.g. 'Russell M. Nelson'"),
  year: z.number().int().min(1900).max(2100).optional().describe("Optional year filter"),
  topK: z.number().int().min(1).max(30).optional().default(12),
});

export interface SearchConferenceTalksDeps {
  /** Semantic corpus language to retrieve against (English by default). */
  language: Language;
  context: RagToolContext;
  onProgress?: (progress: ChatProgressData) => void;
}

type Strategy = "strict" | "relaxed" | "title-not-found" | "semantic-only";
type MatchType = "exact-title" | "confirmed-title" | "not-found" | "semantic";

/**
 * `search_conference_talks`: structured + semantic retrieval over the
 * `conference` namespace with optional speaker, year, and title constraints.
 *
 * Decision flow:
 *   1. Infer missing speaker/year/title from the free-text query.
 *   2. Run the retrieval over multiple query candidates (raw query + title
 *      variants enriched with speaker/year) and merge.
 *   3. Apply strict filters; relax progressively when nothing matches; never
 *      fall back to unrelated same-speaker talks when a title was requested.
 *   4. Annotate the returned payload with `strategy`, `matchType`, and a
 *      human-readable `note` so the model can communicate uncertainty.
 */
export function createSearchConferenceTalksTool({
  language,
  context,
  onProgress,
}: SearchConferenceTalksDeps) {
  const corpusLanguage = language === "eng" ? "English" : "Italian";
  return tool({
    description: `Search General Conference talks by topic with optional speaker and year filters. Pass query and title in ${corpusLanguage}; translate them yourself from the user's language while preserving speaker names and years. Returns ranked chunks with the code to cite each by.`,
    inputSchema,
    execute: async ({ query, title, speaker, year, topK }) => {
      const startedAt = Date.now();
      onProgress?.({
        phase: "sources",
        toolName: "search_conference_talks",
      });

      const inferredSpeaker = inferSpeakerFromQuery(query);
      const effectiveSpeaker = speaker ?? inferredSpeaker;
      const normalizedSpeaker = effectiveSpeaker
        ? normalizeForMatch(effectiveSpeaker)
        : undefined;

      const inferredYear = inferYearFromQuery(query);
      const effectiveYear = year ?? inferredYear;
      const yearString = effectiveYear ? String(effectiveYear) : undefined;

      const requestedTitle = title ?? inferTitleFromQuery(query);

      const queryCandidates = uniqueStrings([
        query,
        ...(requestedTitle
          ? [
              requestedTitle,
              effectiveSpeaker ? `${requestedTitle} ${effectiveSpeaker}` : "",
              effectiveYear ? `${requestedTitle} ${effectiveYear}` : "",
            ]
          : []),
      ]);

      const retrievalTopK = Math.max(topK * 3, 30);
      const key = toolResultCacheKey("search_conference_talks", language, {
        query,
        title: requestedTitle,
        speaker: effectiveSpeaker,
        year: effectiveYear,
        topK,
        queryCandidates,
        retrievalTopK,
        filters: "native", // 0.12.103: results differ from the post-filter-only ones cached before
      });
      const cached = await getToolResultFromCache<SourceChunk[]>(key);
      const chunks = cached ?? (await retrieveWithNativeFilters(queryCandidates, language, retrievalTopK, effectiveSpeaker, effectiveYear));

      if (!cached) {
        void setToolResultInCache(key, chunks);
      }

      const speakerMatches = buildSpeakerMatcher(normalizedSpeaker);
      const yearMatches = buildYearMatcher(yearString);
      const titleMatches = (chunk: SourceChunk) =>
        titleMatchesRequested(chunk.title, requestedTitle);

      const strict = chunks.filter(
        (chunk) => speakerMatches(chunk) && yearMatches(chunk) && titleMatches(chunk)
      );

      // If a title was requested, never fall back to unrelated same-speaker
      // talks. For topical searches without a title, relax speaker/year
      // filters gracefully.
      const titleOnly = requestedTitle ? chunks.filter(titleMatches) : [];
      const relaxed =
        strict.length > 0
          ? strict
          : requestedTitle
            ? titleOnly.filter((chunk) => speakerMatches(chunk) && yearMatches(chunk))
            : uniqueById([
                ...(normalizedSpeaker ? chunks.filter(speakerMatches) : []),
                ...(yearString ? chunks.filter(yearMatches) : []),
              ]);

      const bySpeakerAndYear = chunks.filter((chunk) => speakerMatches(chunk) && yearMatches(chunk));

      const final =
        strict.length > 0
          ? strict
          : relaxed.length > 0
            ? relaxed
            : title
              ? []
              : requestedTitle && bySpeakerAndYear.length > 0
                ? bySpeakerAndYear // only inferred from the query, it may be a quoted verse: keep the topic's results
                : chunks; // nothing by that speaker or year, maybe misread too ("strengthened by the Holy Ghost")

      const exactTitleMatch =
        !!requestedTitle && final.some((chunk) => hasExactTitleEvidence(chunk.title, requestedTitle));
      const confirmedTitleMatch =
        !!requestedTitle &&
        final.some((chunk) => hasConfirmedTitleEvidence(chunk.title, requestedTitle));

      const strategy: Strategy =
        strict.length > 0
          ? "strict"
          : relaxed.length > 0
            ? "relaxed"
            : requestedTitle
              ? "title-not-found"
              : "semantic-only";

      const matchType: MatchType = exactTitleMatch
        ? "exact-title"
        : confirmedTitleMatch
          ? "confirmed-title"
          : requestedTitle
            ? "not-found"
            : "semantic";

      // Deterministic completion: when a requested title is confirmed among the
      // semantic results, replace the partial slice with the COMPLETE talk,
      // fetched by its id prefix (`conference:lang:year:session:slug`) in reading
      // order — so the model sees the whole talk, not whichever chunks semantic
      // search happened to surface. Falls through to the semantic slice if the
      // talk could not be identified or fetched.
      const titleMatchedChunks =
        exactTitleMatch || confirmedTitleMatch
          ? (strict.length > 0 ? strict : final).filter(titleMatches)
          : [];
      const talkKey = pickDominantTalkKey(titleMatchedChunks);
      // Fail open: completion is a best-effort upgrade over the semantic slice.
      // If listing/fetching the full talk errors (transient failure, or a
      // non-serverless index where listPaginated is unsupported), keep the
      // already-valid semantic results rather than failing the whole tool.
      let fullTalk: SourceChunk[] = [];
      if (talkKey) {
        try {
          fullTalk = await fetchConferenceTalkChunks(talkKey, language);
        } catch (error) {
          console.error(
            "Conference talk completion failed; using semantic results",
            error
          );
        }
      }
      const returned = fullTalk.length > 0 ? fullTalk : final.slice(0, topK);
      const indexedChunks = await context.claimChunks(returned, 1);
      // Not complete when the source cap left some of its parts out.
      const completedTalk = fullTalk.length > 0 && fullTalk.every((chunk) => context.codeIfGiven(chunk.id));
      onProgress?.({
        phase: "tools",
        toolName: "search_conference_talks",
        sourceCount: indexedChunks.length,
        cacheHit: !!cached,
        elapsedMs: Date.now() - startedAt,
        retrievalLanguage: language,
      });

      return {
        query,
        queryCandidates,
        speaker: effectiveSpeaker,
        year: effectiveYear,
        language,
        cacheHit: !!cached,
        strategy,
        requestedTitle,
        matchType,
        strictMatches: strict.length,
        total: indexedChunks.length,
        completedTalk,
        note: buildNote({
          requestedTitle,
          strategy,
          noneBy: bySpeakerAndYear.length > 0 ? "" : [effectiveSpeaker && `by ${effectiveSpeaker}`, yearString && `from ${yearString}`].filter(Boolean).join(" "),
          returnedCount: returned.length,
          exactTitleMatch,
          confirmedTitleMatch,
          completedTalk,
        }),
        chunks: indexedChunks.map(({ chunk, code }) =>
          toToolChunk(chunk, code)
        ),
      };
    },
  });
}

// Speaker and year as vector-store filters (`speaker_name` is the exact clean name, `year` a number), so a
// speaker's talks are not limited to whatever the top semantic hits contain. Tries {speaker, year} →
// {speaker} → {year} → no filter: a partial or misspelled name ("Monson") matches nothing natively and
// falls back to the year filter or the plain semantic search, then to the post-filters below.
async function retrieveWithNativeFilters(
  queries: string[],
  language: Language,
  topK: number,
  speaker: string | undefined,
  year: number | undefined
): Promise<SourceChunk[]> {
  const speakerName = speaker ? cleanSpeakerName(speaker) : undefined;
  const filters: EqFilter[] = [];
  if (speakerName && year) filters.push({ speaker_name: { $eq: speakerName }, year: { $eq: year } });
  if (speakerName) filters.push({ speaker_name: { $eq: speakerName } });
  if (year) filters.push({ year: { $eq: year } });
  filters.push({});
  for (const filter of filters) {
    const chunks = uniqueById(await retrieveConferenceCandidates(queries, language, topK, filter));
    if (chunks.length > 0 || Object.keys(filter).length === 0) return chunks;
  }
  return [];
}

/** "Presidente Russell M. Nelson" → "Russell M. Nelson" (the form stored in `speaker_name`). */
export function cleanSpeakerName(speaker: string): string {
  return speaker
    .trim()
    .replace(/^(?:(?:president|presidente|elder|anziano|sister|sorella|brother|fratello|bishop|vescovo)\.?\s+)+/i, "")
    .replace(/\s+/g, " ");
}

// Among title-matched chunks, choose the talk (by id prefix) with the most
// matching chunks — the dominant talk the user almost certainly meant. Returns
// undefined when there are no candidates.
function pickDominantTalkKey(chunks: SourceChunk[]): string | undefined {
  const counts = new Map<string, number>();
  for (const chunk of chunks) {
    const key = conferenceTalkKey(chunk.id);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

function buildNote(args: {
  requestedTitle: string | undefined;
  strategy: Strategy;
  /** The speaker and year asked for, when no talk has them: "by Nelson from 2020". */
  noneBy: string;
  returnedCount: number;
  exactTitleMatch: boolean;
  confirmedTitleMatch: boolean;
  completedTalk: boolean;
}): string {
  const { requestedTitle, strategy, noneBy, returnedCount, exactTitleMatch, confirmedTitleMatch, completedTalk } = args;

  if (returnedCount > 0) {
    if (strategy === "title-not-found" && noneBy)
      return `No talk is titled "${requestedTitle}" and none ${noneBy} was found: these are other talks on the topic, each with its own speaker and date.`;
    if (strategy === "title-not-found") return `No talk is titled "${requestedTitle}": these are talks on the topic.`;
    if (completedTalk)
      return "Returned the complete talk, fetched deterministically by id — these are all of that talk's chunks in reading order.";
    if (exactTitleMatch) return "Results include at least one exact title match.";
    if (confirmedTitleMatch)
      return "Results include chunks whose metadata title matches the requested title.";
    return "Results found based on semantic conference retrieval.";
  }

  if (requestedTitle) {
    return "No conference talk matching the requested title was found in the conference namespace. Do not answer as if the exact requested talk was retrieved.";
  }
  return "No conference matches found in current retrieval results.";
}
