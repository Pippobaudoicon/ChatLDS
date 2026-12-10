import { tool } from "ai";
import { z } from "zod";
import { parseReferences } from "@/lib/scripture/references";
import { getVerseStore, type VerseStore } from "@/lib/scripture/verse-store";
import { fetchVerseChunks, MAX_VERSES } from "@/lib/scripture/verses";
import type { ChatProgressData } from "@/lib/types";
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

export interface GetVersesDeps {
  context: RagToolContext;
  onProgress?: (progress: ChatProgressData) => void;
  /** Defaults to {@link getVerseStore}. */
  store?: VerseStore;
}

/**
 * `get_verses`: the exact, verse-numbered text of explicit references, read from
 * the `scripture_verses` table (never from vector chunks, never truncated). One
 * citable source per chapter span, linked with the verse highlight.
 */
export function createGetVersesTool({ context, onProgress, store }: GetVersesDeps) {
  return tool({
    description: `Exact text of specific scripture verses, numbered verse by verse ("9 …\\n10 …"). Use it whenever the user names chapter and verses (or asks to quote / read / show them), including several references at once ("Mosia 2:17; Giacomo 1:5") and ranges across chapters ("Alma 32:21-33:5"). Pass the references as the user wrote them, without translating book names. Quote verses only from this text. For a whole chapter's themes, cross-references, footnotes or citing talks use lookup_scripture_passage. At most ${MAX_VERSES} verses per call.`,
    inputSchema,
    execute: async ({ references, language }) => {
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
      const indexed = result ? await context.claimChunks(result.chunks, 0) : [];
      onProgress?.({
        phase: "tools",
        toolName: "get_verses",
        sourceCount: indexed.length,
        cacheHit: false,
        elapsedMs: Date.now() - startedAt,
      });

      if (!refs.length) {
        return { references, language, total: 0, error: "No chapter/verse reference recognized. Use lookup_scripture_passage for this request." };
      }
      if (!result) {
        return { references, language, total: 0, error: "Verse text is unavailable right now. Use lookup_scripture_passage." };
      }
      return {
        references,
        language,
        total: indexed.length,
        ...(result.missing.length ? { notFound: `No verses found for: ${result.missing.join("; ")}.` } : {}),
        ...(result.truncated.length
          ? { truncated: `Only the first ${MAX_VERSES} verses are returned; cut: ${result.truncated.join("; ")}. Ask for a narrower range for the rest.` }
          : {}),
        chunks: indexed.map(({ chunk, citationIndex }) => toToolChunk(chunk, citationIndex)),
      };
    },
  });
}
