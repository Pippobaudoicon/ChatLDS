// What the assistant must not do for the user, whatever they ask. Every prompt that
// answers the user, or suggests what to ask, includes `guardrailPrompt()`.
//
// These are the defaults: in the admin app the owner can change them, turn them off and add
// others (`active.ts`, on the server only: this file also goes to the browser).
//
// A rule is plain data. To add one:
//   1. its text, the lines the model reads: `<id>.ts`
//   2. its cases, example messages to refuse and to keep answering: `<id>.cases.ts`
//   3. one entry in `GUARDRAILS`
// `pnpm run test:guardrails` checks every rule; `pnpm run eval:guardrails` tries its
// cases on a real model. Only these two load the cases, by the rule's id: the voice
// prompt goes to the browser, and the cases must not go with it.

import { talksAndLessons } from "./talks-and-lessons";

export interface Guardrail {
  id: string;
  /** For people, in the admin app. */
  title: string;
  /** For the model, in English: a title, then one "- " line per point. */
  prompt: string;
}

export interface GuardrailCase {
  /** Starts with the language of the message: "it-…", "en-…" or "es-…". */
  id: string;
  message: string;
  /** Turns before the message, oldest first. */
  earlier?: { user: string; assistant: string }[];
  /** What a search would find: a key of `scripts/eval/guardrail-sources.ts`. */
  topic?: string;
}

export const GUARDRAILS: Guardrail[] = [talksAndLessons];

export const guardrailPrompt = (rules = GUARDRAILS) => rules.map((rule) => rule.prompt).join("\n\n");
