import type { Language, SourceChunk } from "@/lib/types";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { uniqueById } from "./chunk-formatting";

/** Listener invoked whenever a tool registers new chunks for the response. */
export type ToolSourceListener = (chunks: SourceChunk[]) => void;

/** A chunk together with the code the model cites it by (see `source-codes.ts`). */
export interface CodedToolChunk {
  chunk: SourceChunk;
  code: string;
}

/**
 * Per-request context shared by every RAG tool in a single chat turn.
 *
 * Responsibilities:
 *   - Track the canonical ordered list of chunks the model has been shown in
 *     this turn, so that no tool call gives one twice.
 *   - Pair each new chunk with its code.
 *   - Surface added chunks to the route via `onSources` so they can be
 *     persisted and rendered as source cards.
 */
export interface RagToolContext {
  /** Lock all scripture-producing tools to one language for this turn. */
  resolveScriptureLanguage(requested: Language): Language;
  /**
   * Register a tool call's chunks for the current response. Returns the newly
   * added chunks paired with the code the model should cite.
   *
   * Parallel calls wait for each other (see `trackCall`) and then share the
   * source cap round-robin, lower `priority` first. That way no call is starved
   * by a faster or longer one: a requested passage and topical context both get
   * slots.
   */
  claimChunks(chunks: SourceChunk[], priority: number): Promise<CodedToolChunk[]>;
  /** Run a tool execution as part of the current round. `claimChunks` waits for every tracked call. */
  trackCall<T>(run: () => Promise<T>): Promise<T>;
  /** Code of a chunk already in the turn's context (preloaded or claimed), if any. */
  codeIfGiven(chunkId: string): string | undefined;
}

export interface CreateRagToolContextOptions {
  /** Chunks already injected into the user message (legacy eager retrieval). */
  initialChunks?: SourceChunk[];
  /** Maximum number of unique chunks exposed to the model in this turn. */
  maxChunks?: number;
  /** Notified whenever new chunks are added by a tool call. */
  onSources?: ToolSourceListener;
  /** The conversation's codes. */
  codeOf?: (chunkId: string) => string;
}

export function createRagToolContext(
  options: CreateRagToolContextOptions = {}
): RagToolContext {
  const maxChunks = options.maxChunks ?? Number.POSITIVE_INFINITY;
  let live = uniqueById(options.initialChunks ?? []).slice(0, maxChunks);
  let scriptureLanguage = live.find(
    (chunk) => chunk.source === "scriptures"
  )?.language as Language | undefined;
  const { onSources, codeOf = createSourceCodes() } = options;
  let inFlight = 0;
  let waiting: {
    chunks: SourceChunk[];
    priority: number;
    resolve: (coded: CodedToolChunk[]) => void;
  }[] = [];

  const registerChunks = (chunks: SourceChunk[]): CodedToolChunk[] => {
    const next = [...live];
    const added: SourceChunk[] = [];
    const coded: CodedToolChunk[] = [];
    for (const chunk of chunks) {
      const existingIndex = next.findIndex((existing) => existing.id === chunk.id);
      if (existingIndex >= 0) continue;
      if (next.length >= maxChunks) continue;
      next.push(chunk);
      added.push(chunk);
      coded.push({ chunk, code: codeOf(chunk.id) });
    }
    live = next;
    if (added.length > 0) onSources?.(added);
    return coded;
  };

  // Once every in-flight call has claimed (or failed), deal the free slots one
  // chunk per call in turn. Untracked callers (inFlight 0) register at once.
  const flush = () => {
    if (waiting.length === 0 || waiting.length < inFlight) return;
    const round = waiting.sort((a, b) => a.priority - b.priority);
    waiting = [];
    const seen = new Set(live.map((chunk) => chunk.id));
    const picks = round.map(() => [] as SourceChunk[]);
    const cursors = round.map(() => 0);
    let room = maxChunks - live.length;
    for (let progressed = true; room > 0 && progressed; ) {
      progressed = false;
      round.forEach(({ chunks }, i) => {
        while (room > 0 && cursors[i] < chunks.length) {
          const chunk = chunks[cursors[i]++];
          if (seen.has(chunk.id)) continue;
          seen.add(chunk.id);
          picks[i].push(chunk);
          room -= 1;
          progressed = true;
          break;
        }
      });
    }
    round.forEach((call, i) => call.resolve(registerChunks(picks[i])));
  };

  return {
    resolveScriptureLanguage(requested) {
      scriptureLanguage ??= requested;
      return scriptureLanguage;
    },
    claimChunks(chunks, priority) {
      return new Promise((resolve) => {
        waiting.push({ chunks, priority, resolve });
        flush();
      });
    },
    codeIfGiven(chunkId) {
      return live.some((chunk) => chunk.id === chunkId) ? codeOf(chunkId) : undefined;
    },
    async trackCall(run) {
      inFlight += 1;
      try {
        return await run();
      } finally {
        inFlight -= 1;
        flush();
      }
    },
  };
}
