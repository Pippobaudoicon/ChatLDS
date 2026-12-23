import type { TextStreamPart, ToolSet } from "ai";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { formatSource } from "@/lib/rag/system-prompt";
import type { SourceChunk } from "@/lib/types";

// How earlier turns, with their sources, reach the model, and how the model's
// citations map back to the [1], [2]… the clients open. Tested by `test:chat-history`.
//
// The clients open `[n]` as `sources[n - 1]` of that same answer, and answers are saved
// that way. The model sees and writes codes instead (`source-codes.ts`), one per source for the
// whole conversation: here the saved numbers become codes, and `createAnswerSources` turns the
// codes of the new answer into its own [1], [2]… while it streams.

type StoredMessage = { role: string; content: string; sourcesJson: SourceChunk[] | null };
type ChatMessage = { role: "user" | "assistant"; content: string };

// Characters, about 2.4 per token (measured), so 33K tokens at most. Claude Haiku
// 5.5 costs 5x above 100K input tokens, and prompt, tools and one full search take
// up to 57K (measured). Over the maximum, history drops to half in one step: every trim
// misses the prompt cache once.
export const MAX_HISTORY_CHARS = 80_000;
const KEPT_HISTORY_CHARS = MAX_HISTORY_CHARS / 2;
/** Regenerate sends its sources whole: 50K tokens at most, like one full search. */
export const MAX_FIXED_CHUNKS_CHARS = 120_000;

const CODE = String.raw`[a-z]\d[a-z]`;
/** A code, also miscopied (it starts with a letter: `[1st]` is text), or a number: the saved answers have those, and the model may still write one. */
const LABEL = String.raw`(?:\d{1,3}|[a-z](?=[a-z]*\d)[a-z\d]{1,4})`;
/** Not a link such as `[1](https://…)`. A dash or slash separates codes only: `[1-3]` is text. */
const MARKER = String.raw`\[(?:source\s+)?${LABEL}(?:(?:[,;\s]+|(?<=[a-z])[/–-](?=[a-z]))${LABEL})*\](?!\(https?:)`;
/** A code written as a link. */
const LINKED_CODE = new RegExp(String.raw`(\[${CODE}\])\(https?:[^)\s]*\)`, "gi");
/** Markers in a row, with the space before them: when none stays, the space goes too. */
const MARKERS = new RegExp(String.raw`([ \t]*)(${MARKER}(?:[ \t]*${MARKER})*)`, "gi");
/** An address, to skip, or a code the model wrote in any other form. */
const ADDRESS_OR_CODE = new RegExp(String.raw`(?:https?:|\]\([/#])[^)\s]*|(?<![a-z\d])${CODE}(?![a-z\d])`, "gi");
/** The end of a streamed text that its next piece may still change: markers in a row, an open bracket, the last word. */
const UNFINISHED = new RegExp(String.raw`(?:[ \t]|${MARKER})*(?:\[[^\]]{0,60}|\S+)?$`, "i");

const labelsIn = (markers: string) => markers.toLowerCase().match(new RegExp(String.raw`\b${LABEL}\b`, "g")) ?? [];
const replaceMarkers = (text: string, replace: (label: string) => string) =>
  text.replace(MARKERS, (_, space: string, markers: string) => {
    const replaced = labelsIn(markers).map(replace).join("");
    return replaced && space + replaced;
  });

type Source = { chunk: SourceChunk; chars: number };
/** A trimmed source leaves a null, so the others keep their numbers. */
type Turn = { message: StoredMessage; sources: (Source | null)[] };
type CodeOf = ReturnType<typeof createSourceCodes>;

/** Characters of a source as sent. 40: the code, the number the user sees and the separator between sources. */
const sourceChars = (chunk: SourceChunk) => formatSource(chunk, "").length + 40;

/** The first sources that fit in `MAX_FIXED_CHUNKS_CHARS`, in order, so `[n]` keeps its meaning. */
export function fitFixedChunks(chunks: SourceChunk[]): SourceChunk[] {
  let chars = 0;
  const tooMany = chunks.findIndex((chunk) => (chars += sourceChars(chunk)) > MAX_FIXED_CHUNKS_CHARS);
  return tooMany < 0 ? chunks : chunks.slice(0, tooMany);
}

const answerText = ({ message, sources }: Turn, codeOf: CodeOf) =>
  replaceMarkers(message.content, (n) => {
    const source = sources[Number(n) - 1];
    return source ? `[${codeOf(source.chunk.id)}]` : "";
  });

/** A turn as the model reads it: an answer follows the sources it was based on. */
function renderTurns(turns: Turn[], codeOf: CodeOf): ChatMessage[] {
  const shown = new Set<string>();
  return turns.flatMap((turn): ChatMessage[] => {
    const { message, sources } = turn;
    if (message.role !== "assistant") return [{ role: "user", content: message.content }];
    // Anthropic rejects an empty text block, which would fail every later turn.
    const content = answerText(turn, codeOf);
    if (!content.trim()) return [];
    const blocks = sources.flatMap((source, i) => {
      if (!source) return [];
      const { chunk } = source;
      const code = codeOf(chunk.id);
      if (shown.has(chunk.id)) return `[Source ${code}] | source ${i + 1} | Already given above`;
      shown.add(chunk.id);
      return formatSource(chunk, code, i + 1);
    });
    return [
      ...(blocks.length ? [{ role: "user" as const, content: `Sources of the next answer:\n\n${blocks.join("\n\n---\n\n")}` }] : []),
      { role: "assistant", content },
    ];
  });
}

const textChars = (turns: Turn[]) => turns.reduce((sum, { message }) => sum + message.content.length, 0);
const allChars = (turns: Turn[]) => {
  const shown = new Set<string>();
  let chars = textChars(turns);
  for (const { sources } of turns) {
    for (const source of sources) {
      if (!source) continue;
      chars += shown.has(source.chunk.id) ? 80 : source.chars; // 80: an "Already given" line
      shown.add(source.chunk.id);
    }
  }
  return chars;
};

/** Ids of the sources an answer cites. */
const citedIds = ({ message, sources }: Turn) =>
  [...message.content.matchAll(MARKERS)].flatMap(([, , markers]) => labelsIn(markers).flatMap((n) => sources[Number(n) - 1]?.chunk.id ?? []));

/**
 * Brings the history down to half. Sources no answer in the chat cites go first,
 * then cited ones; in both, the oldest answer's first, from its last source. The
 * latest answer keeps all its sources, because the user may ask about one it did
 * not cite, unless they alone are too many.
 */
function trim(turns: Turn[], cited: Set<string>) {
  while (turns.length > 1 && (textChars(turns) > KEPT_HISTORY_CHARS / 2 || turns[0].message.role !== "user")) turns.shift();
  const drop = (from: Turn[], limit: number) => {
    for (const keepCited of [true, false]) {
      for (const { sources } of from) {
        for (let i = sources.length - 1; i >= 0; i -= 1) {
          const source = sources[i];
          if (!source || (keepCited && cited.has(source.chunk.id))) continue;
          if (allChars(turns) <= limit) return;
          sources[i] = null;
        }
      }
    }
  };
  drop(turns.slice(0, -1), KEPT_HISTORY_CHARS);
  drop(turns.slice(-1), MAX_HISTORY_CHARS);
}

/**
 * The stored messages before this turn as model messages. The result depends
 * only on the stored rows and only grows at its end (except at a trim), so the
 * next turn reads this one's history from the prompt cache.
 */
export function buildChatHistory(stored: readonly StoredMessage[]) {
  const codeOf = createSourceCodes();
  const turns: Turn[] = [];
  const cited = new Set<string>();
  // Replayed from the first message, so every later request trims at the same points.
  for (const message of stored) {
    const chunks = (message.role === "assistant" && message.sourcesJson) || [];
    chunks.forEach((chunk) => codeOf(chunk.id)); // before any trim, which must not change the codes
    const turn: Turn = { message, sources: chunks.map((chunk) => ({ chunk, chars: sourceChars(chunk) })) };
    // A blank answer is not sent, so its sources cannot be cited.
    if (!answerText(turn, codeOf).trim()) turn.sources = [];
    citedIds(turn).forEach((id) => cited.add(id));
    turns.push(turn);
    if (allChars(turns) > MAX_HISTORY_CHARS) trim(turns, cited);
  }
  return {
    messages: renderTurns(turns, codeOf),
    /** Earlier sources the model can see, by code. */
    sources: new Map(turns.flatMap((turn) => turn.sources.flatMap((source): [string, SourceChunk][] => (source ? [[codeOf(source.chunk.id), source.chunk]] : [])))),
    /** The conversation's codes: new sources get theirs from here too. */
    codeOf,
  };
}

/**
 * The sources saved with the answer: what this turn retrieved, plus each earlier
 * source the answer cites, at most `max`. When full, an earlier source takes the
 * place of the last retrieved one not cited yet.
 */
export function createAnswerSources(history: Pick<ReturnType<typeof buildChatHistory>, "sources" | "codeOf">, max: number) {
  const byCode = new Map(history.sources);
  const cited = new Set<string>();
  const unresolved: string[] = [];
  let list: SourceChunk[] = [];
  const has = (chunks: SourceChunk[], { id }: SourceChunk) => chunks.some((chunk) => chunk.id === id);

  // A number is never guessed at: it is no code, so it goes like any other unknown label.
  const cite = (label: string): string => {
    const chunk = byCode.get(label);
    if (chunk && !has(list, chunk)) {
      const free = list.length < max ? list.length : list.findLastIndex((source) => !cited.has(source.id));
      if (free >= 0) list = [...list.slice(0, free), chunk, ...list.slice(free + 1)];
    }
    const index = chunk ? list.findIndex((source) => source.id === chunk.id) : -1;
    if (index < 0) {
      unresolved.push(label);
      return "";
    }
    cited.add(list[index].id);
    return `[${index + 1}]`;
  };
  const toNumbers = (text: string) =>
    replaceMarkers(text.replace(LINKED_CODE, "$1"), cite).replace(ADDRESS_OR_CODE, (found) => (byCode.has(found.toLowerCase()) ? cite(found.toLowerCase()) : found));

  return {
    /** Register retrieved chunks. */
    add(chunks: SourceChunk[]) {
      for (const chunk of chunks) {
        byCode.set(history.codeOf(chunk.id), chunk);
        if (list.length < max && !has(list, chunk)) list = [...list, chunk];
      }
    },
    /** `[n]` in the answer opens `current()[n - 1]`. A new array whenever it changes. */
    current: () => list,
    /** Markers that name no source the model was shown; they are removed from the text. */
    unresolved,
    /** Turns the model's codes into numbers in the text stream, so no code gets out. Goes before `smoothStream`. */
    transform: <TOOLS extends ToolSet>() => {
      let held = "";
      let id = "";
      return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
        transform(part, controller) {
          if (part.type !== "text-delta") {
            if (held) controller.enqueue({ type: "text-delta", id, text: toNumbers(held) });
            held = "";
            controller.enqueue(part);
            return;
          }
          id = part.id;
          const text = held + part.text;
          held = text.match(UNFINISHED)?.[0] ?? "";
          controller.enqueue({ ...part, text: toNumbers(text.slice(0, text.length - held.length)) });
        },
      });
    },
  };
}
