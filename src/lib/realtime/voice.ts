import { createGateway, tool } from "ai";
import { z } from "zod";
import { runSemanticRetrieval } from "@/lib/rag/tools/shared/semantic-retrieval";
import { getIndexLanguage } from "@/lib/rag/language-routing";
import { ALL_SOURCES } from "@/lib/types";
import type { SourceChunk } from "@/lib/types";

// Web voice prototype: the one tool the realtime model can call. Declared via
// the token route, executed here (server) through POST /api/realtime/tool.

// getToken rejects Vercel OIDC (403), so minting needs a Gateway API key. It gets
// its own env var: AI_GATEWAY_API_KEY would take precedence over OIDC for text chat too.
export const realtimeGateway = createGateway({ apiKey: process.env.REALTIME_GATEWAY_API_KEY });

const semanticSearchInput = z.object({
  query: z
    .string()
    .min(1)
    .max(500)
    .describe("Search query written in English (the index language), keeping names and scripture references"),
  language: z.enum(["eng", "ita", "spa"]).describe("Language the user speaks; eng for any other language"),
  originalQuery: z
    .string()
    .max(500)
    .optional()
    .describe("With language ita or spa, always: the same query in that language, to search the General Handbook"),
});

export const voiceTools = { semantic_search: tool({
  description: "Search the LDS scriptures, conference talks, handbook, study helps and gospel topics. Returns short passages with their references.",
  inputSchema: semanticSearchInput,
}) };

const TEXT_LIMIT = 600;
const TOP_K = 6;

const toSpeechResult = (c: SourceChunk) => ({
  reference:
    [c.title, c.speaker, c.book && `${c.book} ${c.chapter ?? ""}${c.verse ? `:${c.verse}` : ""}`.trim(), c.date]
      .filter(Boolean)
      .join(", ") || c.source,
  text: c.text.length > TEXT_LIMIT ? `${c.text.slice(0, TEXT_LIMIT)}…` : c.text,
});

/** Runs the voice `semantic_search` tool. Throws a ZodError on bad input. */
export async function runVoiceSemanticSearch(input: unknown) {
  const { query, language, originalQuery } = semanticSearchInput.parse(input);
  const { chunks } = await runSemanticRetrieval({
    query,
    sources: ALL_SOURCES,
    topK: TOP_K,
    language: getIndexLanguage(),
    scriptureLanguage: language === "ita" ? "ita" : "eng",
    original: { language, query: originalQuery?.trim() || query },
  });
  return { results: chunks.slice(0, TOP_K).map(toSpeechResult) };
}
