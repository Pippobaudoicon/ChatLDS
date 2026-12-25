// Suggested next messages (questions, requests, additions) shown under the composer after an answer. Generated
// by a small separate model call once the answer is saved, so they never delay
// the answer itself; see POST /api/conversations/[id]/follow-ups.

import { generateText, gateway } from "ai";
import { GUARDRAILS, guardrailPrompt } from "@/lib/guardrails";
import { activeGuardrails } from "@/lib/guardrails/active";
import { extractCitationMarkers } from "@/lib/rag/citation-markers";
import { errorSummary } from "@/lib/safe-error";
import type { SourceChunk } from "@/lib/types";

// A small, fast multilingual model: three short suggestions need no more.
// Pinned here rather than read from CHAT_MODEL, so a pricier chat model
// doesn't raise this cost. Deployed as `vmc/chatlds-followup-model`.
const DEFAULT_FOLLOW_UP_MODEL = "meta/muse-ember-1.1";
const FOLLOW_UP_MODEL = process.env.FOLLOW_UP_MODEL?.trim() || DEFAULT_FOLLOW_UP_MODEL;
// Suggestions arriving later than this are no longer useful; give up instead.
const FOLLOW_UP_TIMEOUT_MS = 10_000;

export const MAX_FOLLOW_UPS = 3;
export const MAX_FOLLOW_UP_LENGTH = 120;
// Only the opening of the question and the answer matters for picking next messages; keeps the call cheap.
const MAX_TURN_CHARS = 2500;

/**
 * Clean model output into at most {@link MAX_FOLLOW_UPS} short, distinct
 * suggestions: trims list markers and quotes, drops empty, over-long, or repeated
 * entries and any that just repeat the user's question.
 */
export function normalizeFollowUps(raw: unknown, question = ""): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set([question.trim().toLowerCase()]);
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const text = item
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
      // Quotes wrapping the whole suggestion; a closing quote of an inner
      // quotation ("What does \"x\" mean") stays.
      .replace(/^["'“«]+(.*?)["'”»]+$/, "$1")
      .replace(/\s+/g, " ")
      .trim();
    const key = text.toLowerCase();
    if (!text || text.length > MAX_FOLLOW_UP_LENGTH || seen.has(key)) continue;
    seen.add(key);
    result.push(text);
    if (result.length === MAX_FOLLOW_UPS) break;
  }
  return result;
}

/**
 * Parse the model's plain-text reply: one "- " suggestion per line. (The
 * gateway model doesn't enforce structured output, so no JSON schema is
 * requested.)
 */
export function parseFollowUpText(text: string, question = ""): string[] {
  // Only list items (or bare questions, if the model drops the marker) count —
  // this drops stray echoes of the prompt's role labels or framing.
  const lines = text
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:[-*•]|\d+[.)])\s/.test(line) || line.trim().endsWith("?"));
  return normalizeFollowUps(lines, question);
}

/** A previous message of the conversation, oldest first. */
export interface FollowUpHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface FollowUpInput {
  question: string;
  answer: string;
  /** Messages before `question`, oldest first; only the last few are used. */
  history?: FollowUpHistoryMessage[];
  /** The answer's response sources (`[N]` in the answer is `sources[N - 1]`). */
  sources?: SourceChunk[];
}

// Context budget (characters). The answer stays the main signal; earlier turns
// and sources only anchor the topic, so they get small, capped slices.
const MAX_HISTORY_MESSAGES = 4;
const MAX_HISTORY_MESSAGE_CHARS = 300;
const MAX_SOURCES = 5;
const MAX_SOURCE_CHARS = 220;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** One line per source: reference/title, then its topics and a short summary. */
function describeSource(source: SourceChunk): string {
  const reference = [
    source.book &&
      `${source.book}${source.chapter ? ` ${source.chapter}` : ""}${source.chapter && source.verse ? `:${source.verse}` : ""}`,
    source.title,
    source.speaker,
  ]
    .filter(Boolean)
    .join(" — ");
  const topics = source.topics?.length ? ` (topics: ${source.topics.slice(0, 4).join(", ")})` : "";
  const gist = source.summary || source.text;
  return clip(`${reference || source.source}${topics}: ${gist}`, MAX_SOURCE_CHARS);
}

/**
 * The sources worth showing the suggestion model: those the answer cites with
 * `[N]` first (in citation order), then the best-ranked others, up to
 * {@link MAX_SOURCES}.
 */
export function pickFollowUpSources(answer: string, sources: SourceChunk[] = []): SourceChunk[] {
  const cited = extractCitationMarkers(answer)
    .map((n) => sources[n - 1])
    .filter((s): s is SourceChunk => Boolean(s));
  const rest = sources.filter((s) => !cited.includes(s));
  return [...cited, ...rest].slice(0, MAX_SOURCES);
}

/** The prompt for the suggestion model: recent turns, question, answer, sources. */
export function buildFollowUpPrompt({ question, answer, history = [], sources = [] }: FollowUpInput): string {
  const parts: string[] = [];
  const recent = history.filter((m) => m.content.trim()).slice(-MAX_HISTORY_MESSAGES);
  if (recent.length > 0) {
    parts.push(
      "Earlier in the conversation:\n" +
        recent
          .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${clip(m.content, MAX_HISTORY_MESSAGE_CHARS)}`)
          .join("\n")
    );
  }
  parts.push(`Latest user message:\n${question.trim().slice(0, MAX_TURN_CHARS)}`);
  parts.push(`Assistant answer:\n${answer.trim().slice(0, MAX_TURN_CHARS)}`);
  const picked = pickFollowUpSources(answer, sources);
  if (picked.length > 0) {
    parts.push("Sources the answer is based on:\n" + picked.map((s) => `- ${describeSource(s)}`).join("\n"));
  }
  return parts.join("\n\n");
}

export const followUpInstructions = (guardrails = GUARDRAILS) => [
  "You suggest what the user might send next in a chat about the teachings of The Church of Jesus Christ of Latter-day Saints.",
  `Write ${MAX_FOLLOW_UPS} short messages (under 80 characters each) the USER could send next, in the user's voice.`,
  "Each one is the user speaking to the assistant (like \"Explain…\", \"Can you…\"), never the assistant speaking to the user (not \"Do you want…\", \"Ask me…\").",
  "Stay strictly on the topic of the latest user message and the assistant answer.",
  "Every suggestion must be about something actually said in the answer or in its sources: a point, person, scripture or idea named there, referred to by name (not as \"the source\" or \"the context\").",
  "Do not introduce people, events, scriptures, doctrines or topics that do not appear in the conversation, the answer or the sources.",
  "Prefer plain, safe follow-ups over creative ones: ask to explain a point of the answer more clearly, to go deeper on it, for the scripture or source behind it, or how to apply it.",
  "If the answer is short, vague or says it could not find information, suggest only simple questions the user could really ask next about the same topic; never ask to rephrase the question, to repeat information or to explain why nothing was found.",
  "Keep a neutral, respectful tone. No opinions, no controversy, no speculation.",
  "Requests are fine (e.g. \"Explain the first point more simply\"); end with a question mark only real questions.",
  "Write all of them in the language of the latest user message (if it is too short to tell, the language of the conversation), even though these instructions are in English.",
  "Do not repeat the user's message and do not answer anything.",
  ...(guardrails.length
    ? [`The assistant follows the limits below: never suggest a message that asks it to break them.\n\n${guardrailPrompt(guardrails)}\n`]
    : []),
  "Write exactly one per line, each starting with \"- \", with no quotes or extra text.",
].join("\n");

/** Suggest next messages for a finished turn. Returns `[]` on any error. */
export async function generateFollowUps(input: FollowUpInput): Promise<string[]> {
  // A reply can parse to nothing (echoed instructions, rambling), so one empty
  // parse is retried once before giving up.
  const instructions = followUpInstructions(await activeGuardrails());
  const prompt = buildFollowUpPrompt(input);
  for (let attempt = 0; attempt < 2; attempt++) {
    const followUps = await generateOnce(instructions, prompt, input.question);
    if (followUps.length > 0) return followUps;
  }
  return [];
}

async function generateOnce(instructions: string, prompt: string, question: string): Promise<string[]> {
  try {
    const result = await generateText({
      model: gateway(FOLLOW_UP_MODEL),
      // The least reasoning the model allows. Set it only here: Muse Ember
      // ignores `providerOptions.meta` and then spends the whole budget thinking.
      reasoning: "none",
      // Low temperature: plain on-topic suggestions, not creative tangents
      // (Muse Ember drops it).
      temperature: 0.2,
      instructions,
      prompt,
      // Muse Ember still reasons (about 100 tokens, 225 at most when measured).
      maxOutputTokens: 500,
      abortSignal: AbortSignal.timeout(FOLLOW_UP_TIMEOUT_MS),
    });
    return parseFollowUpText(result.text, question);
  } catch (error) {
    console.error("Follow-up suggestion generation failed", errorSummary(error));
    return [];
  }
}
