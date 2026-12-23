import type { TextStreamPart, ToolSet } from "ai";
import { formatSource } from "@/lib/rag/system-prompt";
import type { SourceChunk } from "@/lib/types";

// How earlier turns, with their sources, reach the model, and how the model's
// citations map back to the [1], [2]… the clients open. Tested by `test:chat-history`.
//
// Numbering: the clients open `[n]` as `sources[n - 1]` of that same answer, so
// across turns the model sees `[turn.n]` (answer 2's third source is [2.3]) and
// plain `[n]` for what it retrieves now. `createAnswerSources` turns both back
// into the answer's own [1], [2]… while it streams.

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

const LABEL = String.raw`\d{1,3}(?:\.\d{1,3})?`;
const MARKER = new RegExp(String.raw`\[(?:source\s+)?(${LABEL}(?:\s*[,;]\s*${LABEL})*)\]`, "gi");
/** A marker still being streamed at the end of the text. */
const PARTIAL_MARKER = /\[(?:s[a-z]*\s*)?[\d.,;\s]{0,40}$/i;

const replaceMarkers = (text: string, replace: (label: string) => string) =>
  text.replace(MARKER, (_, labels: string) => labels.split(/[,;]/).map((label) => replace(label.trim())).join(""));

type Source = { chunk: SourceChunk; chars: number };
/** A trimmed source leaves a null, so the others keep their labels. */
type Turn = { message: StoredMessage; number: number; sources: (Source | null)[] };

/** Characters of a source as sent. 40: the label and the separator between sources. */
const sourceChars = (chunk: SourceChunk) => formatSource(chunk, "").length + 40;

/** The first sources that fit in `MAX_FIXED_CHUNKS_CHARS`, in order, so `[n]` keeps its meaning. */
export function fitFixedChunks(chunks: SourceChunk[]): SourceChunk[] {
  let chars = 0;
  const tooMany = chunks.findIndex((chunk) => (chars += sourceChars(chunk)) > MAX_FIXED_CHUNKS_CHARS);
  return tooMany < 0 ? chunks : chunks.slice(0, tooMany);
}

const answerText = ({ message, number, sources }: Turn) =>
  replaceMarkers(message.content, (n) => (sources[Number(n) - 1] ? `[${number}.${n}]` : ""));

/** A turn as the model reads it: an answer follows the sources it was based on. */
function renderTurns(turns: Turn[]): ChatMessage[] {
  const shown = new Map<string, string>();
  return turns.flatMap((turn): ChatMessage[] => {
    const { message, number, sources } = turn;
    if (message.role !== "assistant") return [{ role: "user", content: message.content }];
    // Anthropic rejects an empty text block, which would fail every later turn.
    const content = answerText(turn);
    if (!content.trim()) return [];
    const blocks = sources.flatMap((source, i) => {
      if (!source) return [];
      const { chunk } = source;
      const label = `${number}.${i + 1}`;
      const first = shown.get(chunk.id);
      if (first) return `[Source ${label}] Same as [Source ${first}]`;
      shown.set(chunk.id, label);
      return formatSource(chunk, label);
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
      chars += shown.has(source.chunk.id) ? 80 : source.chars; // 80: a "Same as" line
      shown.add(source.chunk.id);
    }
  }
  return chars;
};

/** Ids of the sources an answer cites. */
const citedIds = ({ message, sources }: Turn) =>
  [...message.content.matchAll(MARKER)].flatMap(([, labels]) => labels.split(/[,;]/).flatMap((n) => sources[Number(n) - 1]?.chunk.id ?? []));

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
  let answers = 0;
  const turns: Turn[] = [];
  const cited = new Set<string>();
  // Replayed from the first message, so every later request trims at the same points.
  for (const message of stored) {
    if (message.role === "assistant") answers += 1;
    const chunks = (message.role === "assistant" && message.sourcesJson) || [];
    const turn: Turn = { message, number: answers, sources: chunks.map((chunk) => ({ chunk, chars: sourceChars(chunk) })) };
    // A blank answer is not sent: it keeps its number, but its sources cannot be cited.
    if (!answerText(turn).trim()) turn.sources = [];
    citedIds(turn).forEach((id) => cited.add(id));
    turns.push(turn);
    if (allChars(turns) > MAX_HISTORY_CHARS) trim(turns, cited);
  }
  return {
    messages: renderTurns(turns),
    /** Earlier sources the model can see, by label ("2.3"). */
    sources: new Map(turns.flatMap((turn) => turn.sources.flatMap((source, i): [string, SourceChunk][] => (source ? [[`${turn.number}.${i + 1}`, source.chunk]] : [])))),
    /** The number of the answer being written. */
    turn: answers + 1,
  };
}

/**
 * The sources saved with the answer: what this turn retrieved, plus each earlier
 * source the answer cites, at most `max`. When full, an earlier source takes the
 * place of the last retrieved one not cited yet.
 */
export function createAnswerSources(history: Pick<ReturnType<typeof buildChatHistory>, "sources" | "turn">, max: number) {
  const retrieved: SourceChunk[] = [];
  const cited = new Set<string>();
  const unresolved: string[] = [];
  let list: SourceChunk[] = [];
  const has = (chunks: SourceChunk[], { id }: SourceChunk) => chunks.some((chunk) => chunk.id === id);

  const cite = (label: string): string => {
    const [first, second] = label.split(".");
    const chunk =
      second === undefined ? retrieved[Number(first) - 1]
      : Number(first) !== history.turn ? history.sources.get(label)
      : retrieved.length ? retrieved[Number(second) - 1]
      : history.sources.get(`${history.turn - 1}.${second}`); // nothing retrieved in this answer: it can only mean the previous one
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

  return {
    /** Register retrieved chunks, in the order their `citationIndex` was given. */
    add(chunks: SourceChunk[]) {
      for (const chunk of chunks) {
        if (has(retrieved, chunk)) continue;
        retrieved.push(chunk);
        if (list.length < max && !has(list, chunk)) list = [...list, chunk];
      }
    },
    /** `[n]` in the answer opens `current()[n - 1]`. A new array whenever it changes. */
    current: () => list,
    /** Markers that name no source the model was shown; they are removed from the text. */
    unresolved,
    /** Rewrites the model's markers in the text stream. Goes before `smoothStream`. */
    transform: <TOOLS extends ToolSet>() => {
      let held = "";
      let id = "";
      return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
        transform(part, controller) {
          if (part.type !== "text-delta") {
            if (held) controller.enqueue({ type: "text-delta", id, text: held });
            held = "";
            controller.enqueue(part);
            return;
          }
          id = part.id;
          const text = held + part.text;
          held = text.match(PARTIAL_MARKER)?.[0] ?? "";
          controller.enqueue({ ...part, text: replaceMarkers(text.slice(0, text.length - held.length), cite) });
        },
      });
    },
  };
}
