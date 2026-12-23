import { tool } from "ai";
import { z } from "zod";
import { retrieve } from "@/lib/rag/retriever";
import {
  getToolResultFromCache,
  setToolResultInCache,
  toolResultCacheKey,
} from "@/lib/rag/cache";
import { parseScriptureSelection } from "@/lib/rag/scripture-reference";
import type { ChatProgressData, CorpusLanguage, SourceChunk } from "@/lib/types";
import { toToolChunk } from "../shared/chunk-formatting";
import { expandRelatedContext, filterRelatedToLanguage } from "../shared/related-context";
import { graphRerank } from "../shared/graph-rerank";
import { isGraphRerankEnabled, isVerseTableEnabled, scriptureIndexVersion } from "@/lib/rag/flags";
import { parseReferences } from "@/lib/scripture/references";
import { getVerseStore, type VerseStore } from "@/lib/scripture/verse-store";
import { fetchVerseChunks } from "@/lib/scripture/verses";
import { fetchCrossRefChunks, passageContextVerses, type CrossRefResult } from "@/lib/scripture/cross-refs";
import type { IndexedToolChunk, RagToolContext } from "../shared/tool-context";

const inputSchema = z.object({
  reference: z
    .string()
    .min(1)
    .describe("Scripture reference or request, e.g. '2 Nefi 2' or 'Moroni 10:4-5'"),
  language: z
    .enum(["eng", "ita"])
    .describe("Indexed scripture language matching the user's original question: eng or ita"),
  topK: z.number().int().min(1).max(30).optional().default(16),
});

// How many cross-referenced/study-help chunks to attach as supporting context.
// A passage lookup is intentionally generous: the whole point is the scriptural
// web around the requested verses, so we expand from every passage chunk.
const RELATED_CONTEXT_CAP = 24;

/**
 * Cached shape for a passage lookup: the neutral, pre-rerank split. Storing the
 * passage and its related context separately lets the (flag-dependent) graph
 * rerank run after the cache read — the requested passage stays pinned while the
 * supporting context is reordered. Bump the `v` param in the cache key if this
 * shape changes.
 */
interface CachedPassage {
  passage: SourceChunk[];
  related: SourceChunk[];
  /** Structured passage chunks found before the MAX_PASSAGE_CHUNKS cut. */
  passageFound?: number;
}

// The schema's topK maximum: a structured passage is never cut below this (topK only sizes the semantic fill).
const MAX_PASSAGE_CHUNKS = 30;

/**
 * Tool payload chunks: the requested passage whole (no 1200-character cut),
 * related context trimmed as usual, plus the verse ranges the passage covers so
 * the model never calls a verse inside them unavailable.
 */
export function toPassagePayload(indexed: IndexedToolChunk[], passageIds: Set<string>) {
  const passageVerses = indexed
    .filter(({ chunk }) => passageIds.has(chunk.id) && chunk.chapter !== undefined && chunk.verse)
    .map(({ chunk }) => `${chunk.book ?? ""} ${chunk.chapter}:${chunk.verse}`.trim());
  return {
    ...(passageVerses.length
      ? {
          passageVerses,
          passageNote:
            "The requested passage chunks hold the complete text of these verse ranges (their `verse` field). A verse inside a returned range is present in its chunk: never say it is unavailable or missing.",
        }
      : {}),
    chunks: indexed.map(({ chunk, citationIndex }) =>
      toToolChunk(chunk, citationIndex, { fullText: passageIds.has(chunk.id) })
    ),
  };
}

/**
 * What the results hold: with RAG_VERSE_TABLE on, the exact verses and the cited
 * cross-references come first (when the table has them); off, only vector chunks,
 * so the model is never promised exact text or \`crossReferences\` it will not get.
 */
function resultsSentence(): string {
  return isVerseTableEnabled()
    ? "Results start with the exact, verse-numbered text of the reference (when available), then the passage chunks, the exact text of the verses its footnotes cite (`crossReferences` says which verse cites which), and study-help chunks."
    : "Results hold the passage chunks of the reference, then related chunks: the cross-referenced scripture passages and study-help chunks.";
}

export interface LookupScripturePassageDeps {
  context: RagToolContext;
  onProgress?: (progress: ChatProgressData) => void;
  /** Exact verse text source; defaults to {@link getVerseStore}. */
  verseStore?: VerseStore;
}

/**
 * `lookup_scripture_passage`: structured retrieval of a scripture passage by
 * reference. Applies strict book/chapter filtering on top of the semantic
 * search and falls back to the unfiltered list when the strict filter would
 * have returned nothing. The reference is NOT translated — book names are
 * resolved through language-invariant aliases/slugs — and chunks are returned in
 * the selected scripture language. It never falls back to the other language.
 */
export function createLookupScripturePassageTool({
  context,
  onProgress,
  verseStore,
}: LookupScripturePassageDeps) {
  return tool({
    description: `Retrieve scripture passages (Bible: Old and New Testament, Book of Mormon, D&C, Pearl of Great Price) by reference or scripture-focused query. Pass the reference in the user's own language (e.g. "Giovanni 3:16" or "John 3:16") and select the matching indexed language ("ita" or "eng"). Book names are matched language-invariantly, so do not translate the reference. ${resultsSentence()} Each passage chunk carries \`notes\` (the footnotes of each verse: cross-references and Topical Guide / Bible Dictionary entries, keyed by verse number) and \`talks\` (the 3 most recent general conference talks citing each verse: "Title | Speaker | YYYY-MM"). \`talks\` is not a complete list: for "which talks cite Alma 7:11", also call search_conference_talks.`,
    inputSchema,
    execute: async ({ reference, language, topK }) => {
      const startedAt = Date.now();
      language = context.resolveScriptureLanguage(language);
      onProgress?.({
        phase: "sources",
        toolName: "lookup_scripture_passage",
      });

      // Cache the NEUTRAL candidate set (passage + related, pre-rerank) split so
      // that the flag-dependent graph rerank can be applied after the cache read.
      // This keeps cache hits correct when RAG_GRAPH_RERANK is flipped. `v` is a
      // cache-shape version: bump it whenever the cached structure changes so old
      // (differently-shaped) entries are ignored rather than mis-parsed.
      // Cache by original normalized reference + preferred scripture language, so
      // an Italian and an English request for the same passage stay separate.
      const key = toolResultCacheKey("lookup_scripture_passage", language, {
        reference,
        topK,
        index: scriptureIndexVersion(),
        v: 8,
      });
      const cached = await getToolResultFromCache<CachedPassage>(key);

      let passage: SourceChunk[];
      let relatedContext: SourceChunk[];
      let passageFound: number | undefined;
      if (cached) {
        ({ passage, related: relatedContext, passageFound } = cached);
      } else {
        const chunks = await retrieve(reference, ["scriptures"], language, topK, {
          scriptureLanguage: language,
          // "Alma 32 e la fede": the whole passage first, semantic results only fill what is left.
          // (not MAX_PASSAGE_CHUNKS: the slice below cuts at 30 and sets `truncated`, which needs the real count)
          pinnedLimit: Number.POSITIVE_INFINITY,
        });
        const selection = parseScriptureSelection(reference, language);

        const strictChunks: SourceChunk[] = selection
          ? chunks.filter((chunk) => {
              // Match the language-invariant book slug (chunk id 3rd segment:
              // `scriptures:<lang>:<bookSlug>:…`). The `book` metadata is the
              // display name in the chunk's language ("Giovanni" vs "John") and
              // selection.canonicalBook is Italian, so a name comparison fails
              // across languages — the slug is authoritative.
              const sameBook = chunk.id.split(":")[2] === selection.bookSlug;
              const sameChapter = selection.chapters.includes(chunk.chapter ?? -1);
              return sameBook && sameChapter;
            })
          : chunks;

        passage = strictChunks.length > 0 ? strictChunks.slice(0, MAX_PASSAGE_CHUNKS) : chunks.slice(0, topK);
        passageFound = strictChunks.length;
        // Attach the passage's cross-references + study-help context (graph) in
        // the passage's ACTUAL language (the model-selected language, or the
        // fallback language when the passage was only available there). The graph
        // stores English edges, so expandRelatedContext localizes scripture refs
        // to this language; the filter then drops anything still cross-language
        // (e.g. English-only study helps) — single-language direct-passage contract.
        const passageLanguage = (passage[0]?.language as CorpusLanguage | undefined) ?? language;
        relatedContext = filterRelatedToLanguage(
          await expandRelatedContext(passage, passageLanguage, { cap: RELATED_CONTEXT_CAP }),
          passageLanguage
        );
        void setToolResultInCache(key, { passage, related: relatedContext, passageFound });
      }

      // Graph-aware rerank of the supporting context (flag-gated), applied AFTER
      // the cache read so flipping RAG_GRAPH_RERANK takes effect immediately:
      // cross-references shared by several passage verses float to the top, while
      // the requested passage itself stays pinned in verse order.
      const ranked = isGraphRerankEnabled()
        ? graphRerank(passage, relatedContext, { rerankSeeds: false })
        : [...passage, ...relatedContext];
      // The exact, verse-numbered text of the reference (scripture_verses table)
      // goes first and is never truncated; the vector chunks keep the per-verse
      // notes / talks and the non-scripture related context. Not cached: primary-key reads.
      // RAG_VERSE_TABLE off: vector chunks and graph context only, as before the tables.
      const store = verseStore ?? getVerseStore();
      const refs = isVerseTableEnabled() ? parseReferences(reference) : [];
      const verses = refs.length
        ? await fetchVerseChunks(refs, language, store).catch((error) => {
            console.warn("[lookup_scripture_passage] verse store unavailable", error);
            return null;
          })
        : null;
      // Related scripture = only the verses the footnotes cite (requested verses
      // first, then the rest of the passage), exact text from the same table.
      // Whole related chunks stay only for non-scripture sources (study helps…).
      const crossRefs: CrossRefResult | null = verses?.rows.length
        ? await fetchCrossRefChunks({
            primary: verses.rows,
            secondary: await passageContextVerses(passage, verses.rows, store, language),
            language,
            store,
          }).catch((error) => {
            console.warn("[lookup_scripture_passage] cross-references unavailable", error);
            return null;
          })
        : null;
      const passageIds = new Set(passage.map((c) => c.id));
      // Only when there are cited verses to show instead (an export without
      // cross_refs, or verses without footnotes, keep the related scripture chunks).
      const supporting = crossRefs?.chunks.length
        ? [...ranked.filter((c) => passageIds.has(c.id) || c.source !== "scriptures"), ...crossRefs.chunks]
        : ranked;
      const finalChunks = [...(verses?.chunks ?? []), ...supporting];

      const indexedChunks = await context.claimChunks(finalChunks, 0);
      onProgress?.({
        phase: "tools",
        toolName: "lookup_scripture_passage",
        sourceCount: indexedChunks.length,
        cacheHit: !!cached,
        elapsedMs: Date.now() - startedAt,
      });

      return {
        reference,
        language,
        cacheHit: !!cached,
        total: indexedChunks.length,
        ...(crossRefs?.links.length ? { crossReferences: crossRefs.links } : {}),
        ...(crossRefs?.omitted
          ? { crossReferencesOmitted: `${crossRefs.omitted} more cross-referenced verses were left out (cap). Use get_verses for any you need.` }
          : {}),
        ...(verses?.truncated.length
          ? { versesTruncated: `Exact verse text was cut at the verse limit for: ${verses.truncated.join("; ")}.` }
          : {}),
        ...(passageFound && passageFound > MAX_PASSAGE_CHUNKS
          ? { truncated: `The requested passage has at least ${passageFound} chunks; only the first ${MAX_PASSAGE_CHUNKS} are returned. Ask for a narrower chapter or verse range to see the rest.` }
          : {}),
        // Only the strictly matched passage is sent whole; the semantic fallback is not the requested text.
        // With the exact verses in front, the passage chunks only add notes/talks and keep the usual cut.
        ...toPassagePayload(
          indexedChunks,
          new Set(passageFound && !verses?.chunks.length ? passage.map((chunk) => chunk.id) : [])
        ),
      };
    },
  });
}
