import { detectPromptLanguage } from "@/lib/rag/language-routing";
import { INDEXED_LANGUAGES, type CorpusLanguage, type SourceChunk, type UiLanguage } from "@/lib/types";
import {
  lastReferenceIn,
  parseReferences,
  resolveFollowUpReference,
  type ParsedReference,
} from "./references";
import type { VerseStore } from "./verse-store";
import { fetchVerseChunks } from "./verses";

/** References preloaded per message at most. */
const MAX_PRELOADED_REFERENCES = 5;
/** Recent messages searched for the reference a follow-up ("dal 9 all'11") continues. */
const FOLLOW_UP_WINDOW = 6;

/**
 * Scripture language of the preloaded verses: the prompt's language when it is
 * clear (English for other detected languages), else the alias the user typed
 * ("Zac" → ita, "Zech" → eng), else the UI language.
 */
export function preloadLanguage(
  question: string,
  refs: ParsedReference[],
  uiLanguage: UiLanguage
): CorpusLanguage {
  const prompt = detectPromptLanguage(question);
  if (prompt.scriptureLanguage) return prompt.scriptureLanguage;
  if (prompt.code !== "und") return "eng";
  const alias = refs.find((ref) => ref.aliasLanguage !== null)?.aliasLanguage;
  const indexed = INDEXED_LANGUAGES.find((language) => language === alias);
  if (indexed) return indexed;
  return uiLanguage === "ita" ? "ita" : "eng";
}

/**
 * The references in the user's message that name verses ("Zac 9:9-11",
 * "Alma 32:21,27"), or, if none, a verse follow-up ("riportami i versi dal 9
 * all'11") resolved against the last reference in the user's recent messages
 * (`history`: user messages only, oldest first — an answer cites many
 * cross-references, so assistant text would pick the wrong one).
 * Chapter-only references are left to `lookup_scripture_passage`.
 */
export function detectVerseReferences(question: string, history: string[]): ParsedReference[] {
  const own = parseReferences(question).filter((ref) => ref.spans.some((span) => span.start !== undefined));
  if (own.length > 0) return own.slice(0, MAX_PRELOADED_REFERENCES);
  const followUp = resolveFollowUpReference(question, lastReferenceIn(history.slice(-FOLLOW_UP_WINDOW)));
  return followUp && followUp.spans[0].start !== undefined ? [followUp] : [];
}

/** The preload gives up after this long (the Neon HTTP driver has no timeout of its own). */
export const PRELOAD_TIMEOUT_MS = 1500;

/**
 * Exact verse chunks to preload into the user message, so the passage the user
 * named reaches the model whole and verse-numbered even if it calls no tool.
 * Never throws and never waits more than `timeoutMs`: on a store error or a slow
 * store the turn simply runs without them (the tools still work).
 */
export async function preloadReferencedVerses(input: {
  question: string;
  history: string[];
  uiLanguage: UiLanguage;
  store: VerseStore;
  timeoutMs?: number;
}): Promise<SourceChunk[]> {
  const refs = detectVerseReferences(input.question, input.history);
  if (refs.length === 0) return [];
  const language = preloadLanguage(input.question, refs, input.uiLanguage);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SourceChunk[]>((resolve) => {
    timer = setTimeout(() => {
      console.warn("[verses] preload skipped: verse store too slow");
      resolve([]);
    }, input.timeoutMs ?? PRELOAD_TIMEOUT_MS);
  });
  const load = fetchVerseChunks(refs, language, input.store).then(
    (result) => result.chunks,
    (error) => {
      console.warn("[verses] preload skipped: verse store unavailable", error);
      return [];
    }
  );
  try {
    return await Promise.race([load, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
