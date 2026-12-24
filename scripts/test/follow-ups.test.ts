/**
 * Pure tests for cleaning suggested follow-up questions.
 *
 * Run: `pnpm run test:follow-ups`
 */
import {
  buildFollowUpPrompt,
  MAX_FOLLOW_UP_LENGTH,
  normalizeFollowUps,
  parseFollowUpText,
  pickFollowUpSources,
} from "@/lib/chat/follow-ups";
import type { SourceChunk } from "@/lib/types";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean) => {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

check("non-array output gives no suggestions", same(normalizeFollowUps("a question?"), []));
check(
  "list markers, quotes and extra spaces are removed",
  same(normalizeFollowUps(["1. What is faith?", "- \"Where is it  taught?\"", "• «Come applicarlo?»"]), [
    "What is faith?",
    "Where is it taught?",
    "Come applicarlo?",
  ])
);
check(
  "an inner quotation keeps its closing quote",
  same(normalizeFollowUps(['Cosa significa "guardare avanti al frutto"']), ['Cosa significa "guardare avanti al frutto"'])
);
check(
  "empty, non-string, over-long and repeated entries are dropped",
  same(
    normalizeFollowUps(["", 3, "x".repeat(MAX_FOLLOW_UP_LENGTH + 1), "Why?", "why?", "How?"]),
    ["Why?", "How?"]
  )
);
check(
  "a suggestion equal to the user's question is dropped",
  same(normalizeFollowUps(["What is grace?", "Where is grace taught?"], " what is grace? "), [
    "Where is grace taught?",
  ])
);
check(
  "at most three suggestions",
  normalizeFollowUps(["A?", "B?", "C?", "D?"]).length === 3
);
check(
  "plain-text reply: one question per line is parsed and cleaned",
  same(parseFollowUpText("1. What is faith?\r\n- Where is it taught?\n\nCome applicarlo?", "What is faith?"), [
    "Where is it taught?",
    "Come applicarlo?",
  ])
);
check(
  "requests and statements in list items are kept",
  same(parseFollowUpText("Here you go:\n- Fammi un esempio pratico\n- Parlami del secondo punto\n- Come lo applico?"), [
    "Fammi un esempio pratico",
    "Parlami del secondo punto",
    "Come lo applico?",
  ])
);
check("empty reply gives no suggestions", same(parseFollowUpText("  \n\n"), []));
check(
  "non-question lines (prompt echoes, framing) are dropped",
  same(parseFollowUpText("user\nHere are some questions\nWhat is faith?\nTell me more"), ["What is faith?"])
);

const source = (id: string, extra: Partial<SourceChunk> = {}): SourceChunk => ({
  id,
  text: `text of ${id}`,
  source: "conference",
  score: 0.5,
  language: "eng",
  ...extra,
});
const sources = ["a", "b", "c", "d", "e", "f", "g"].map((id) => source(id));
check(
  "cited sources come first, in citation order, then the others, at most five",
  same(
    pickFollowUpSources("Faith [3] and hope [source 1], again [3]; bogus [99].", sources).map((s) => s.id),
    ["a", "c", "b", "d", "e"]
  )
);
check("no sources gives an empty pick", same(pickFollowUpSources("Answer [1]."), []));

const prompt = buildFollowUpPrompt({
  question: "And the second one?",
  answer: "The second principle is repentance [1].",
  history: [
    { role: "user", content: "old " + "x".repeat(400) },
    { role: "assistant", content: "Older answer" },
    { role: "user", content: "What are the first principles of the gospel?" },
    { role: "assistant", content: "Faith, repentance, baptism and the gift of the Holy Ghost." },
    { role: "user", content: "Tell me about the first one." },
  ],
  sources: [
    source("s1", {
      source: "scriptures",
      book: "Articles of Faith",
      chapter: 1,
      verse: "4",
      topics: ["repentance", "faith"],
      summary: "The first principles and ordinances of the Gospel.",
    }),
  ],
});
check("prompt keeps only the last four earlier messages", !prompt.includes("old x") && prompt.includes("Older answer"));
check(
  "prompt anchors the topic of an elliptic question in earlier turns",
  prompt.includes("first principles of the gospel") && prompt.includes("Latest user message:\nAnd the second one?")
);
check(
  "prompt lists the cited source with reference and topics",
  prompt.includes("- Articles of Faith 1:4 (topics: repentance, faith): The first principles")
);
check(
  "earlier messages are clipped",
  prompt.split("\n").every((line) => !line.startsWith("User:") || line.length <= 310)
);
check(
  "without history or sources the prompt has only question and answer",
  !buildFollowUpPrompt({ question: "Q?", answer: "A." }).includes("Earlier") &&
    !buildFollowUpPrompt({ question: "Q?", answer: "A." }).includes("Sources")
);

check(
  "a very long question is clipped",
  buildFollowUpPrompt({ question: "q".repeat(100_000), answer: "A." }).length < 3000
);

console.log(`\n${total - failures}/${total} passed`);
if (failures > 0) process.exit(1);
