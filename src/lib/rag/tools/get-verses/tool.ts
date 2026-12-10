import { tool } from "ai";
import { z } from "zod";
import { parseReferences } from "@/lib/scripture/references";
import { getVerseStore, type VerseStore } from "@/lib/scripture/verse-store";
import { fetchVerseChunks, MAX_SPANS, MAX_VERSES } from "@/lib/scripture/verses";
import type { ChatProgressData, CorpusLanguage } from "@/lib/types";
import { createLookupScripturePassageTool } from "../lookup-scripture-passage/tool";
import { toToolChunk } from "../shared/chunk-formatting";
import type { RagToolContext } from "../shared/tool-context";

const inputSchema = z.object({
  references: z
    .string()
    .min(1)
    .describe("One or more exact references, e.g. 'Zaccaria 9:9-11', 'Alma 32:21,27; Ether 12:6' or 'John 3:16'"),
  language: z
    .enum(["eng", "ita"])
    .describe("Indexed scripture language matching the user's original question: eng or ita"),
});

/** The execution options a tool receives (passed on to the lookup fallback). */
type LookupOptions = Parameters<NonNullable<ReturnType<typeof createLookupScripturePassageTool>["execute"]>>[1];

export interface GetVersesDeps {
  context: RagToolContext;
  onProgress?: (progress: ChatProgressData) => void;
  /** Defaults to {@link getVerseStore}. */
  store?: VerseStore;
  /**
   * Runs when the table gives no verse at all (store error, empty or missing
   * table): the turn has a single tool round, so get_verses answers with the
   * lookup_scripture_passage result itself instead of telling the model to call it.
   * Defaults to that tool's execute.
   */
  lookup?: (reference: string, language: CorpusLanguage, options: LookupOptions) => Promise<object>;
}

/**
 * `get_verses`: the exact, verse-numbered text of explicit references, read from
 * the `scripture_verses` table (never from vector chunks, never truncated). One
 * citable source per chapter span, linked with the verse highlight. Registered
 * only with RAG_VERSE_TABLE on.
 */
export function createGetVersesTool({ context, onProgress, store, lookup }: GetVersesDeps) {
  const runLookup =
    lookup ??
    ((reference: string, language: CorpusLanguage, options: LookupOptions) =>
      createLookupScripturePassageTool({ context, onProgress, verseStore: store }).execute!(
        { reference, language, topK: 16 },
        options
      ) as Promise<object>);
  return tool({
    description: `Exact text of specific scripture verses, numbered verse by verse ("9 …\\n10 …"). Use it whenever the user names chapter and verses (or asks to quote / read / show them), including several references at once ("Mosia 2:17; Giacomo 1:5") and ranges across chapters ("Alma 32:21-33:5"). Pass the references as the user wrote them, without translating book names. Quote verses only from this text. For a whole chapter's themes, cross-references, footnotes or citing talks use lookup_scripture_passage. At most ${MAX_VERSES} verses and ${MAX_SPANS} chapters per call.`,
    inputSchema,
    execute: async ({ references, language }, options) => {
      const startedAt = Date.now();
      language = context.resolveScriptureLanguage(language);
      onProgress?.({ phase: "sources", toolName: "get_verses" });

      const refs = parseReferences(references);
      const result = refs.length
        ? await fetchVerseChunks(refs, language, store ?? getVerseStore()).catch((error) => {
            console.warn("[get_verses] verse store unavailable", error);
            return null;
          })
        : null;

      // No verse at all (unparsed reference, store down, table empty or not
      // loaded): answer with the passage lookup, which reads the vector index.
      if (!result?.chunks.length) {
        if (result === null && refs.length) console.warn("[get_verses] falling back to lookup_scripture_passage");
        const fallback = await runLookup(references, language, options);
        return {
          ...fallback,
          references,
          note: "Exact verse text was not available, so these are lookup_scripture_passage results for the same reference. Quote only what their chunks contain.",
        };
      }

      const indexed = await context.claimChunks(result.chunks, 0);
      onProgress?.({
        phase: "tools",
        toolName: "get_verses",
        sourceCount: indexed.length,
        cacheHit: false,
        elapsedMs: Date.now() - startedAt,
      });
      // Verses the preload (or an earlier call) already put in the Context are not repeated.
      const claimed = new Set(indexed.map(({ chunk }) => chunk.id));
      const already = result.chunks
        .filter((chunk) => !claimed.has(chunk.id))
        .map((chunk) => context.citationIndexOf(chunk.id))
        .filter((index): index is number => index !== undefined);
      return {
        references,
        language,
        total: indexed.length,
        ...(already.length
          ? { note: `Already in the Context as ${already.map((n) => `[${n}]`).join(", ")}: quote and cite those verses from there.` }
          : {}),
        ...(result.missing.length ? { notFound: `No verses found for: ${result.missing.join("; ")}.` } : {}),
        ...(result.truncated.length
          ? { truncated: `Only the first ${MAX_VERSES} verses of the first ${MAX_SPANS} chapters are returned; cut: ${result.truncated.join("; ")}. Ask for a narrower range for the rest.` }
          : {}),
        chunks: indexed.map(({ chunk, citationIndex }) => toToolChunk(chunk, citationIndex)),
      };
    },
  });
}
