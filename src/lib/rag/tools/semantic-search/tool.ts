import { tool } from "ai";
import { z } from "zod";
import { SUPER_SOURCES } from "@/lib/types";
import type { ChatProgressData, Language, SourceType } from "@/lib/types";
import { toToolChunk } from "../shared/chunk-formatting";
import { runSemanticRetrieval } from "../shared/semantic-retrieval";
import type { RagToolContext } from "../shared/tool-context";
import { getVerseStore, type VerseStore } from "@/lib/scripture/verse-store";
import { expandScriptureHits } from "@/lib/scripture/verses";
import { isVerseTableEnabled } from "@/lib/rag/flags";

const SOURCE_VALUES: SourceType[] = SUPER_SOURCES;

const inputSchema = z.object({
  query: z
    .string()
    .min(1)
    .describe("Free-text query for general topical retrieval across selected sources"),
  language: z.enum(["eng", "ita", "spa"]).describe("Language of the user's question; eng for any other language"),
  originalQuery: z
    .string()
    .optional()
    .describe(
      "With language ita or spa, always: the same query in that language, in the Church's own terms. It searches the General Handbook, which is also in Italian and Spanish"
    ),
  topK: z
    .number()
    .int()
    .min(1)
    .max(40)
    .optional()
    .describe(
      "Optional upper bound on chunks to return. Defaults to the per-turn topK chosen in the chat UI."
    ),
  sources: z
    .array(z.enum(SOURCE_VALUES as [SourceType, ...SourceType[]]))
    .min(1)
    .optional()
    .describe(
      "Optional override of the source namespaces to query. Defaults to the per-turn sources chosen in the chat UI."
    ),
});

export interface SemanticSearchDeps {
  /** Semantic corpus language to retrieve against (English by default). */
  language: Language;
  /** Sources selected in the chat UI for this turn. */
  defaultSources: SourceType[];
  /** topK selected in the chat UI for this turn. */
  defaultTopK: number;
  context: RagToolContext;
  onProgress?: (progress: ChatProgressData) => void;
  /** Exact verse text for scripture hits; defaults to {@link getVerseStore}. */
  verseStore?: VerseStore;
}

/**
 * `semantic_search`: general-purpose RAG retrieval. This is the tool the model
 * should call for any topical question that does not have a more specific
 * tool (scripture reference → `lookup_scripture_passage`, talk title /
 * speaker → `search_conference_talks`).
 *
 * The tool wraps {@link retrieve} and uses the same Upstash-backed cache that
 * the route used to call eagerly. This keeps latency parity with the previous
 * eager-retrieval design while ensuring retrieval only runs when the model
 * actually needs it.
 *
 * Defaults `sources` and `topK` to the values the user picked in the UI for
 * this turn. The model can override them when it is confident that a wider or
 * narrower scope would help (e.g. forcing `["scriptures"]` for a doctrinal
 * cross-reference search).
 */
export function createSemanticSearchTool({
  language,
  defaultSources,
  defaultTopK,
  context,
  onProgress,
  verseStore,
}: SemanticSearchDeps) {
  // Ceiling for the model's `sources` override = exactly what the user enabled in
  // the UI. "Super" is explicit: it sends the full SUPER_SOURCES set, so that case
  // is already covered without special-casing. (Previously, selecting all the VISIBLE
  // toggles — ALL_SOURCES.length — was mis-read as Super and silently unlocked the
  // hidden namespaces the user never picked.)
  const allowedSources = new Set<SourceType>(defaultSources);
  const corpusLanguage = language === "eng" ? "English" : "Italian";

  return tool({
    description: `Run a general semantic search across the user's selected LDS sources. Pass the query in ${corpusLanguage}; translate it yourself from the user's language while preserving names and scripture references. Use this when the question is topical and does not target a specific scripture reference or conference talk. Returns ranked chunks with the code to cite each by.`,
    inputSchema,
    execute: async ({ query, language: questionLanguage, originalQuery, topK, sources }) => {
      const startedAt = Date.now();
      const effectiveScriptureLanguage =
        context.resolveScriptureLanguage(questionLanguage === "ita" ? "ita" : "eng");
      const effectiveTopK = topK ?? defaultTopK;
      const requestedSources = sources && sources.length > 0 ? sources : defaultSources;
      const filteredSources = requestedSources.filter((source) => allowedSources.has(source));
      const effectiveSources = filteredSources.length > 0 ? filteredSources : defaultSources;

      onProgress?.({
        phase: "sources",
        toolName: "semantic_search",
      });

      const { chunks, cacheHit } = await runSemanticRetrieval({
        query,
        sources: effectiveSources,
        topK: effectiveTopK,
        language,
        scriptureLanguage: effectiveScriptureLanguage,
        original: { language: questionLanguage, query: originalQuery?.trim() || query },
      });

      // Scripture hits become the exact verse window from the table (whole, numbered).
      const expanded = isVerseTableEnabled() ? await expandScriptureHits(chunks, verseStore ?? getVerseStore()) : chunks;
      const indexedChunks = await context.claimChunks(expanded, 2);
      onProgress?.({
        phase: "tools",
        toolName: "semantic_search",
        sourceCount: indexedChunks.length,
        cacheHit,
        elapsedMs: Date.now() - startedAt,
        retrievalLanguage: language,
      });

      return {
        query,
        language,
        sources: effectiveSources,
        cacheHit,
        total: indexedChunks.length,
        chunks: indexedChunks.map(({ chunk, code }) =>
          toToolChunk(chunk, code)
        ),
      };
    },
  });
}
