/**
 * Pure tests for the conversation context of POST /api/chat: earlier turns with
 * their sources, citation numbering across turns, and the one-round tool loop.
 * The model is a mock: no network.
 *
 * Run: `pnpm run test:chat-history`
 */
import { isStepCount, simulateReadableStream, smoothStream, streamText, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import { buildChatHistory, createAnswerSources, fitFixedChunks, MAX_FIXED_CHUNKS_CHARS, MAX_HISTORY_CHARS } from "@/lib/chat/history";
import { linkifyInlineCitations } from "@/lib/rag/citation-links";
import { buildSystemPrompt, formatContext } from "@/lib/rag/system-prompt";
import { MAX_CHAT_STEPS, prepareChatToolStep } from "@/lib/rag/tool-loop-policy";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { createRagTools } from "@/lib/rag/tools";
import type { SourceChunk } from "@/lib/types";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail: unknown = "") => {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  (${JSON.stringify(detail)})`}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const chunk = (id: string, text = `text of ${id}`): SourceChunk =>
  ({ id, text, source: "scriptures", score: 1, language: "ita", title: id, url: `https://example.org/${id}` });
const user = (content: string) => ({ role: "user", content, sourcesJson: null });
const answer = (content: string, ...sources: SourceChunk[]) => ({ role: "assistant", content, sourcesJson: sources });
const ids = (chunks: SourceChunk[]) => chunks.map((c) => c.id).join();

// ── History ─────────────────────────────────────────────────────────────────
const [a, b, c] = ["a", "b", "c"].map((id) => chunk(id));
const stored = [user("q1"), answer("A says [1]. B says [Source 2], not [7].", a, b), user("q2"), answer("Again [1] and [2].", b, c)];
const history = buildChatHistory(stored);
const [A, B, C] = [a, b, c].map(({ id }) => history.codeOf(id));
check("an answer follows its sources", same(history.messages.map((m) => m.role), ["user", "user", "assistant", "user", "user", "assistant"]));
check("sources carry their code and the number the user sees", history.messages[1].content.includes(`[Source ${A}] | source 1 | Title: a`) && history.messages[1].content.includes("text of b"));
check("saved numbers become codes; one past the list goes with its space", history.messages[2].content === `A says [${A}]. B says [${B}], not.`, history.messages[2].content);
check("a repeated source keeps its code and is not sent twice", history.messages[4].content.includes(`[Source ${B}] | source 1 | Already given above`) && !history.messages[4].content.includes("text of b"));
check("codes resolve to the stored chunks", history.sources.get(C)?.id === "c" && history.sources.get(B)?.id === "b" && history.sources.size === 3);
check("no history: first answer", same(buildChatHistory([]).messages, []));

// Codes: all different, a letter, a digit and a letter, none of the prompt's examples.
const codeOf = createSourceCodes();
const codes = Array.from({ length: 2888 }, (_, i) => codeOf(`${i}`));
check("codes are all different", new Set(codes).size === codes.length);
check("codes are no word, number or prompt example", codes.every((code) => /^[b-df-hj-km-np-tv-xz][2-9][b-df-hj-km-np-tv-xz]$/.test(code) && !buildSystemPrompt().includes(`[${code}]`)));
check("a source keeps its code", codeOf("0") === codes[0] && createSourceCodes()("0") === codes[0]);

// A blank stored answer: not sent, sources not citable.
for (const blank of ["", " \n", "[9]"]) {
  const { messages, sources, codeOf } = buildChatHistory([user("q1"), answer(blank, a), user("q2"), answer("A [1].", a)]);
  check(
    `blank answer ${JSON.stringify(blank)} is skipped with its sources`,
    same(messages.map((m) => m.role), ["user", "user", "user", "assistant"]) && messages[2].content.includes("text of a") && messages.every((m) => m.content.trim() !== ""),
    messages
  );
  check("the next answer's source can be cited", messages[3].content === `A [${codeOf("a")}].` && same([...sources.keys()], [codeOf("a")]));
}

// Byte-stable: each turn's history starts with the previous one's, also when
// Postgres jsonb returns the keys of a chunk in another order.
const reordered = stored.map((m) => ({ ...m, sourcesJson: m.sourcesJson?.map((s) => Object.fromEntries(Object.entries(s).reverse()) as unknown as SourceChunk) ?? null }));
const before = buildChatHistory(stored).messages;
const after = buildChatHistory([...reordered, user("q3"), answer("ok")]).messages;
check("the next turn extends the same bytes", same(after.slice(0, before.length), before));

// Trimming, uncited sources first. Six sources of 6K each in answers 1 and 2, then
// three in the latest: over 80K, all the uncited ones of 1 and 2 must go.
const big = (id: string) => chunk(id, "x".repeat(5_900));
const six = (n: number) => Array.from("abcdef", (letter) => big(`${n}${letter}`));
const [first, second] = [six(1), six(2)];
const shown = (h: ReturnType<typeof buildChatHistory>) => [...h.sources.values()].map((s) => s.id).join(" ");
const relevant = buildChatHistory([user("q1"), answer("One [2], two [5].", ...first), user("q2"), answer("Three [Source 3].", ...second), user("q3"), answer("Four [1].", big("3a"), big("3b"), first[3])]);
check("uncited sources go first, the latest answer keeps all", shown(relevant) === "1b 1e 2c 3a 3b 1d", shown(relevant));
const code = relevant.codeOf;
check("codes and card numbers do not shift", relevant.messages[2].content === `One [${code("1b")}], two [${code("1e")}].` && relevant.messages[1].content.includes(`[Source ${code("1e")}] | source 5 | Title: 1e`) && !relevant.messages[1].content.includes(code("1a")));
check("a trim does not change the codes given before it", code("1a") === codes[0] && code("2a") === codes[6]);
check("a repeated source whose first copy went is sent whole", relevant.messages[7].content.includes(`[Source ${code("1d")}] | source 3 | Title: 1d`) && !relevant.messages[7].content.includes("Already given"));
// Answer 1 did not cite its source 1, but answer 2 cites its own copy of it.
const citedLater = buildChatHistory([user("q1"), answer("One [2].", ...first, ...second.slice(0, 5)), user("q2"), answer("Again [1].", first[0]), user("q3"), answer("x", big("3a"), big("3b"), big("3c"))]);
check("a source only a later answer cites stays too", shown(citedLater) === "1a 1b 1c 3a 3b 3c", shown(citedLater));
const allCited = buildChatHistory(Array.from({ length: 14 }, (_, i) => [user("q"), answer("[1]", big(`${i}`))]).flat());
check("only cited sources left: the oldest go, down to half", shown(allCited) === "8 9 10 11 12 13", shown(allCited));
check("a repeated source counts once", buildChatHistory(Array.from({ length: 12 }, () => [user("q"), answer("[1]", ...first)]).flat()).sources.size === 6);

// Long chats stay bounded, in few large steps.
const long = Array.from({ length: 40 }, (_, i) => [user(`q${i}`), answer(`answer ${i} [1]`, chunk(`s${i}`, "x".repeat(12_000)), chunk(`t${i}`, "y".repeat(12_000)))]).flat();
let trims = 0;
let biggest = 0;
let previous = buildChatHistory([]).messages;
for (let n = 2; n <= long.length; n += 2) {
  const { messages } = buildChatHistory(long.slice(0, n));
  if (!same(messages.slice(0, previous.length), previous)) trims += 1;
  biggest = Math.max(biggest, messages.reduce((sum, m) => sum + m.content.length, 0));
  previous = messages;
}
check("history never exceeds the cap", biggest <= MAX_HISTORY_CHARS, biggest);
// 24K of sources per answer, as a large search: half the maximum lasts two answers.
check("trims leave room for the cache to hit", trims > 0 && trims <= 40 / 2, trims);
const trimmed = buildChatHistory(long);
check("the latest sources survive, the oldest go", trimmed.sources.has(trimmed.codeOf("s39")) && !trimmed.sources.has(trimmed.codeOf("s0")));
check("a trimmed answer keeps its text without markers", trimmed.messages[0].role === "user" && trimmed.messages.some((m) => /^answer \d+$/.test(m.content)));
check("one answer with too many sources cannot pass the cap", buildChatHistory([user("q"), answer("a [1]", chunk("huge", "x".repeat(MAX_HISTORY_CHARS)))]).sources.size === 0);

// Under 100K input tokens (2.4 characters each) with a full history: 7.5K of
// prompt and tools, plus one full search (50K measured) or regenerate's chunks.
const tokens = (chars: number) => chars / 2.4;
check("history + a full search stay under 100K tokens", tokens(MAX_HISTORY_CHARS) + 57_500 < 95_000);
check("history + regenerate's chunks stay under 100K tokens", tokens(MAX_HISTORY_CHARS + MAX_FIXED_CHUNKS_CHARS) + 7_500 < 95_000);
const whole = Array.from({ length: 50 }, (_, i) => chunk(`w${i}`, "x".repeat(4_900)));
const fitted = fitFixedChunks(whole);
check("too many fixed chunks: the first ones that fit", fitted.length > 20 && same(fitted, whole.slice(0, fitted.length)) && formatContext(fitted, createSourceCodes()).length <= MAX_FIXED_CHUNKS_CHARS, fitted.length);
check("real fixed chunks are all kept", fitFixedChunks(whole.map((w) => ({ ...w, text: w.text.slice(0, 1_700) }))).length === 50);

// ── Citations ───────────────────────────────────────────────────────────────
/** Streams `deltas` as the model's answer through the route's transforms. */
async function write(sources: ReturnType<typeof createAnswerSources>, deltas: string[]) {
  const result = streamText({
    model: new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t" },
            ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
            { type: "text-end", id: "t" },
            FINISH("stop"),
          ],
        }),
      }),
    }),
    prompt: "q",
    experimental_transform: [sources.transform, smoothStream({ delayInMs: null })],
  });
  let streamed = "";
  for await (const part of result.stream) if (part.type === "text-delta") streamed += part.text;
  const [step] = await result.steps;
  return { streamed, saved: step.text };
}
type LanguageModelV4StreamPart = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer Part> ? Part : never;
const FINISH = (unified: "stop" | "tool-calls") => ({
  type: "finish" as const,
  finishReason: { unified, raw: unified },
  usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
});

async function main() {
  const noSearch = createAnswerSources(history, 10);
  const reply = await write(noSearch, [`B [${B[0]}`, `${B.slice(1)}] and C [${C.slice(0, 2)}`, `${C[2]}][${B}], x [Sour`, `ce ${C.toUpperCase()}]. Not [4] nor [k0m], in [1830] [`, "Alma](https://x)."]);
  check("answer without a search: own numbers, in order of citation", reply.saved === "B [1] and C [2][1], x [2]. Not nor, in [1830] [Alma](https://x).", reply.saved);
  check("the saved text is the streamed text", reply.saved === reply.streamed);
  check("only the cited earlier sources are saved", ids(noSearch.current()) === "b,c", ids(noSearch.current()));
  check("a number is not guessed at: removed and recorded, like an unknown code", same(noSearch.unresolved, ["4", "k0m"]), noSearch.unresolved);
  check("the web link opens the right source", linkifyInlineCitations("C [2]", noSearch.current()) === "C [\\[2\\]](https://example.org/c)");

  // Unknown or miscopied codes leave no hole; a code outside a marker still becomes a number.
  // Links and words in brackets stay as they are; a code written as a link is a citation.
  const links = "[1](https://x.org/1), [1Cor 13](https://x.org/13), [1Ne 3](https://x.org/3), [1, 2](https://x.org/2) the [1st] and [2a]";
  const text = [
    `One [k0m], two [${A}] [k0m]; three [k0m][${B}, ${A}] (${C}). Four [k77].\n[${C}] end, [sic] p2p https://x.org/${A} ${B}`,
    `${links} [Alma](https://x.org/${A}/${B}) [Alma](/s/${A}) [${B}](https://x.org/b), [k0m](https://x.org/k) end`,
    `[${A}-${B}] [${A}/${C}] [k0m/${B}] _${C}_ ${A}/${B} x${A} [${Array(12).fill(A).join(", ")}] [${A},\n${B}] [1-3]`,
  ].join("\n");
  const want = [
    `One, two [1]; three [2][1] ([3]). Four.\n[3] end, [sic] p2p https://x.org/${A} [2]`,
    `${links} [Alma](https://x.org/${A}/${B}) [Alma](/s/${A}) [2], end`,
    `[1][2][1][3][2] _[3]_ [1]/[2] x${A} ${"[1]".repeat(12)}[1][2] [1-3]`,
  ].join("\n");
  const cuts = await Promise.all(
    Array.from({ length: 13 }, async (_, n) => {
      const sources = createAnswerSources(history, 10);
      const deltas = n ? text.match(new RegExp(`[^]{1,${n}}`, "g"))! : [text];
      const { saved, streamed } = await write(sources, deltas);
      return saved === want && streamed === want && same(sources.unresolved, ["k0m", "k0m", "k0m", "k77", "k0m", "k0m"]) ? "" : `${n}: ${saved}`;
    })
  );
  check("the same text however the stream cuts it", cuts.every((cut) => !cut), cuts.filter(Boolean));

  const mixed = createAnswerSources(history, 10);
  mixed.add([chunk("n1"), chunk("n2"), chunk("n1"), b]);
  const [n1, n2] = ["n1", "n2"].map(history.codeOf);
  const mixedReply = await write(mixed, [`New [${n2}], [${n1}], old [${A}], both [${n1}, ${C}], again [${B}].`]);
  check("retrieved sources keep their numbers, earlier ones follow", mixedReply.saved === "New [2], [1], old [4], both [1][5], again [3].", mixedReply.saved);
  check("saved list matches", ids(mixed.current()) === "n1,n2,b,a,c", ids(mixed.current()));

  const free = createAnswerSources(history, 3);
  free.add([chunk("n1"), chunk("n2"), chunk("n3")]);
  const [f1, f2, f3] = ["n1", "n2", "n3"].map(history.codeOf);
  const freeReply = await write(free, [`New [${f1}], old [${A}], old [${C}], evicted [${f2}], evicted [${f3}].`]);
  check("free cap: earlier sources take uncited places", freeReply.saved === "New [1], old [3], old [2], evicted, evicted.", freeReply.saved);
  check("free cap holds and every marker still opens its source", ids(free.current()) === "n1,c,a", ids(free.current()));
  check("no citations, no search: nothing saved", (await write(createAnswerSources(history, 10), ["Prego!"])).saved === "Prego!");

  // ── Tool loop ─────────────────────────────────────────────────────────────
  // A model that asks for a search at every step: one round runs, the next is
  // refused, tools and instructions stay the same, and the last step must answer.
  let searches = 0;
  const rag = createRagTools({ language: "eng", sources: ["scriptures"], topK: 5, codeOf: createSourceCodes() });
  const tools = { ...rag, note: tool({ inputSchema: z.object({}), execute: async () => "ok" }) };
  const refused = await (rag.semantic_search.execute as unknown as (i: unknown, o: unknown) => Promise<{ limitReached?: boolean }>)(
    {},
    { toolCallId: "2", messages: [{ role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "get_verses", output: { type: "text", value: "" } }] }, { role: "tool", content: [{ type: "tool-result", toolCallId: "0", toolName: "semantic_search", output: { type: "text", value: "" } }] }] }
  );
  check("a second retrieval round is refused", refused.limitReached === true);
  const model = new MockLanguageModelV4({
    doStream: async ({ toolChoice }) => ({
      stream: simulateReadableStream<LanguageModelV4StreamPart>({
        chunks: toolChoice?.type === "none"
          ? [{ type: "stream-start", warnings: [] }, { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "answer" }, { type: "text-end", id: "t" }, FINISH("stop")]
          : [{ type: "stream-start", warnings: [] }, { type: "tool-call", toolCallId: String((searches += 1)), toolName: "note", input: "{}" }, FINISH("tool-calls")],
      }),
    }),
  });
  const loop = streamText({ model, tools, instructions: "system", prompt: "q", stopWhen: isStepCount(MAX_CHAT_STEPS), prepareStep: ({ steps }) => prepareChatToolStep(steps) });
  check("the last step always answers", (await loop.text) === "answer" && searches === MAX_CHAT_STEPS - 1, searches);
  const calls = model.doStreamCalls;
  check("every step sends the same tools", calls.every((call) => same(call.tools, calls[0].tools)));
  check("every step extends the same prompt", calls.every((call, i) => i === 0 || same(call.prompt.slice(0, calls[i - 1].prompt.length), calls[i - 1].prompt)));
  check("regenerate with fixed chunks calls no tool", prepareChatToolStep([], true)?.toolChoice === "none" && prepareChatToolStep([]) === undefined);
{
  const m = [{ role: "user", content: "q" }];
  const after = prepareChatToolStep([{}], false, m, "Chi era Lehi?")?.messages;
  check("question repeated last, after the tool steps only", prepareChatToolStep([], false, m) === undefined && after?.length === 2 && after[0] === m[0] && after[1]?.content.includes('"Chi era Lehi?"'));
}

  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
}
main();
