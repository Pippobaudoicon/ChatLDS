import type { ToolExecutionOptions } from "ai";
import type { ChatProgressData, Language, SourceChunk, SourceType } from "@/lib/types";
import { isVerseTableEnabled } from "@/lib/rag/flags";
import { createComeFollowMeTool } from "./come-follow-me/tool";
import { createGetVersesTool } from "./get-verses/tool";
import { createLookupScripturePassageTool } from "./lookup-scripture-passage/tool";
import { createSearchConferenceTalksTool } from "./search-conference-talks/tool";
import { createSemanticSearchTool } from "./semantic-search/tool";
import { RETRIEVAL_LIMIT_REACHED, withToolCallBudget } from "./shared/tool-call-budget";
import {
  createRagToolContext,
  type ToolSourceListener,
} from "./shared/tool-context";

export type { RagToolContext, ToolSourceListener } from "./shared/tool-context";

export interface CreateRagToolsOptions {
  /** Semantic corpus language (English by default) expected in semantic /
   * conference tool arguments. */
  language: Language;
  /** Today where the user is (YYYY-MM-DD). Defaults to today in UTC. */
  today?: string;
  /** Sources selected in the chat UI for this turn. */
  sources: SourceType[];
  /** topK selected in the chat UI for this turn. */
  topK: number;
  /**
   * Chunks already injected into the user message via legacy eager retrieval.
   * Pass an empty array when the route relies on tools for all retrieval.
   */
  initialChunks?: SourceChunk[];
  /** Maximum number of unique chunks exposed to the model in this turn. */
  maxChunks?: number;
  /** Maximum `semantic_search` executions in the turn (specific lookups are not counted). */
  maxRetrievalCalls?: number;
  /** Notified whenever a tool registers new chunks for the response. */
  onSources?: ToolSourceListener;
  /** The conversation's codes: the same function the answer's citations are read back with. */
  codeOf: (chunkId: string) => string;
  /** Notified as tools start and finish so the UI can show live progress. */
  onProgress?: (progress: ChatProgressData) => void;
}

/**
 * Build the RAG tool set for a single chat turn.
 *
 * All tools share a {@link RagToolContext}, so that a chunk first surfaced by
 * `semantic_search` is not given again if `lookup_scripture_passage` later returns it.
 *
 * Tools exposed:
 *   - `semantic_search` — general topical retrieval (default for any
 *     non-specialized question).
 *   - `lookup_scripture_passage` — scripture-by-reference retrieval.
 *   - `get_verses` — exact verse-numbered text of explicit references
 *     (only with RAG_VERSE_TABLE on).
 *   - `search_conference_talks` — conference-talk retrieval with optional
 *     speaker / year / title filters.
 *   - `come_follow_me` — the "Come, Follow Me" schedule and lessons.
 */
export function createRagTools(options: CreateRagToolsOptions) {
  const {
    language,
    today = new Date().toISOString().slice(0, 10),
    sources,
    topK,
    initialChunks,
    maxChunks,
    maxRetrievalCalls,
    onSources,
    codeOf,
    onProgress,
  } = options;

  const context = createRagToolContext({ initialChunks, maxChunks, onSources, codeOf });

  // Parallel calls in the round share the source cap (see claimChunks). The round
  // waits for every tool anyway, so this adds no latency. ponytail: only calls
  // already started are awaited; a call emitted after the others claimed gets
  // what is left (tool calls stream in milliseconds apart, retrieval takes ~1 s).
  // Only one round: history carries no tool messages, so a retrieval result among
  // the step's messages means this turn has already retrieved.
  const tracked = <T extends { execute?: unknown }>(toolDef: T): T => {
    const execute = toolDef.execute as (input: unknown, options: ToolExecutionOptions<unknown>) => Promise<unknown>;
    return {
      ...toolDef,
      execute: async (input: unknown, options: ToolExecutionOptions<unknown>) =>
        options.messages.some((m) => m.role === "tool" && m.content.some((part) => part.type === "tool-result" && part.toolName in tools))
          ? RETRIEVAL_LIMIT_REACHED
          : context.trackCall(() => execute(input, options)),
    };
  };

  const tools = {
    semantic_search: tracked(
      createSemanticSearchTool({
        language,
        defaultSources: sources,
        defaultTopK: topK,
        context,
        onProgress,
      })
    ),
    lookup_scripture_passage: tracked(createLookupScripturePassageTool({ context, onProgress })),
    // Exact verse text: only once the verse tables are loaded (RAG_VERSE_TABLE).
    ...(isVerseTableEnabled() ? { get_verses: tracked(createGetVersesTool({ context, onProgress })) } : {}),
    search_conference_talks: tracked(
      createSearchConferenceTalksTool({ language, context, onProgress })
    ),
    come_follow_me: tracked(createComeFollowMeTool({ context, today, onProgress })),
  };

  // Only topical search counts against the budget: a specific lookup is what the
  // user asked for, so it always runs (still within the single retrieval round)
  // and gets its share of the cap.
  return withToolCallBudget(tools, ["semantic_search"], maxRetrievalCalls);
}
