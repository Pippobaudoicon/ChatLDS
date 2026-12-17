/**
 * Pure regression tests for navigation-safe chat generation state.
 *
 * Run: `pnpm run test:chat-lifecycle`
 */
import { Chat } from "@ai-sdk/react";
import type { UIMessage, UIMessageChunk } from "ai";

import {
  CHAT_GENERATION_PENDING_STALE_AFTER_MS,
  CHAT_GENERATION_STALE_AFTER_MS,
  isChatGenerationActive,
  isChatGenerationStale,
  matchesChatGenerationSnapshot,
  resolvePersistedUserTurn,
  shouldCommitGeneration,
  shouldResumeChatStream,
} from "@/lib/chat/generation";
import {
  assistantVersionsByPosition,
  chatErrorKind,
  withRegeneratedVersion,
  CHAT_GENERATION_CLAIM_TIMEOUT_MS,
  CHAT_GENERATION_TRANSPORT_ERROR_GRACE_MS,
  isGenerationClaimTimedOut,
  mergeRefreshedConversationFirstPage,
  polledStatusEndsTurn,
  regeneratedAnswer,
  shouldAutoFocusNewChatComposer,
  shouldFailGenerationClaim,
  shouldShowPendingAssistant,
} from "@/lib/chat/client-lifecycle";
import { messagesToOpen, toChatMessage } from "@/lib/chat/stored-messages";
import {
  groupConversationsByAge,
  mergeConversationPages,
  upsertConversationItem,
} from "@/lib/chat/conversation-list";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean) => {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

check("streaming is active", isChatGenerationActive("streaming"));
check("complete is not active", !isChatGenerationActive("complete"));
check("error is not active", !isChatGenerationActive("error"));

const now = Date.now();
check(
  "fresh generation is not stale",
  !isChatGenerationStale(
    "streaming",
    new Date(now - CHAT_GENERATION_STALE_AFTER_MS + 1),
    now
  )
);
check(
  "expired generation is stale",
  isChatGenerationStale(
    "streaming",
    new Date(now - CHAT_GENERATION_STALE_AFTER_MS - 1),
    now
  )
);
check(
  "completed generation never becomes stale",
  !isChatGenerationStale(
    "complete",
    new Date(now - CHAT_GENERATION_STALE_AFTER_MS * 2),
    now
  )
);
check(
  "unclaimed first turn uses the shorter stale window",
  isChatGenerationStale(
    "streaming",
    new Date(now - CHAT_GENERATION_PENDING_STALE_AFTER_MS - 1),
    now,
    true
  )
);

check(
  "active Redis stream is resumable",
  shouldResumeChatStream("streaming", "stream-1", true)
);
check(
  "polling fallback does not attempt resume",
  !shouldResumeChatStream("streaming", null, false)
);
check(
  "completed stream is not resumable",
  !shouldResumeChatStream("complete", "stream-1", true)
);

check("matching turn can commit", shouldCommitGeneration("turn-1", "turn-1"));
check("older turn cannot commit", !shouldCommitGeneration("turn-2", "turn-1"));
check(
  "stale recovery CAS matches the same active turn",
  matchesChatGenerationSnapshot("streaming", "turn-1", "turn-1")
);
check(
  "stale recovery CAS rejects a replacement turn",
  !matchesChatGenerationSnapshot("streaming", "turn-2", "turn-1")
);
check(
  "stale recovery CAS rejects a completed generation",
  !matchesChatGenerationSnapshot("complete", "turn-1", "turn-1")
);

const storedMessages = [
  { id: 1, role: "user", content: "Earlier question" },
  { id: 2, role: "assistant", content: "Earlier answer" },
  { id: 3, role: "user", content: "Current question" },
];
const resolved = resolvePersistedUserTurn(storedMessages, 3, "Current question");
check("pre-persisted first turn is recognized", resolved.currentMessage?.id === 3);
check(
  "current pre-persisted turn is excluded from model history",
  resolved.priorMessages.map((message) => message.id).join(",") === "1,2"
);
check(
  "mismatched persisted turn is rejected",
  resolvePersistedUserTurn(storedMessages, 3, "Different question").currentMessage === null
);
check(
  "an older identical user row cannot be reused",
  resolvePersistedUserTurn(
    [
      { id: 1, role: "user", content: "Repeated question" },
      { id: 2, role: "assistant", content: "Earlier answer" },
      { id: 3, role: "user", content: "Repeated question" },
    ],
    1,
    "Repeated question"
  ).currentMessage === null
);
check(
  "a persisted user id cannot be replayed after completion",
  resolvePersistedUserTurn(
    [
      { id: 3, role: "user", content: "Current question" },
      { id: 4, role: "assistant", content: "Current answer" },
    ],
    3,
    "Current question"
  ).currentMessage === null
);

check(
  "generation claim remains pending inside grace period",
  !isGenerationClaimTimedOut(
    now - CHAT_GENERATION_CLAIM_TIMEOUT_MS + 1,
    now
  )
);
check(
  "generation claim expires at bounded timeout",
  isGenerationClaimTimedOut(now - CHAT_GENERATION_CLAIM_TIMEOUT_MS, now)
);
check(
  "transport error keeps a short server-claim grace period",
  !shouldFailGenerationClaim(
    now - CHAT_GENERATION_TRANSPORT_ERROR_GRACE_MS + 1,
    true,
    now
  )
);
check(
  "transport error fails after its server-claim grace period",
  shouldFailGenerationClaim(
    now - CHAT_GENERATION_TRANSPORT_ERROR_GRACE_MS,
    true,
    now
  )
);

const question = (id: string) => ({ id, role: "user" as const, parts: [{ type: "text" as const, text: "Q" }] });
const reply = { id: "old", role: "assistant" as const, parts: [{ type: "text" as const, text: "Old answer" }] };
check(
  "pending assistant follows the newest user even with older answers",
  shouldShowPendingAssistant([question("q1"), reply, question("q2")], true)
);
check(
  "pending assistant is not duplicated once the answer has text",
  !shouldShowPendingAssistant([question("q1"), reply], true)
);
check("no pending assistant without a running turn", !shouldShowPendingAssistant([question("q1")], false));

const poll = { askedBeforeClaim: false, readingStream: false, endSeenBefore: false };
check("a polled end closes a turn this tab does not read", polledStatusEndsTurn(poll));
check(
  "a status asked for before the claim belongs to the previous turn",
  !polledStatusEndsTurn({ ...poll, askedBeforeClaim: true, endSeenBefore: true })
);
check(
  "the stream ends its own turn, unless it stays silent for one more poll",
  !polledStatusEndsTurn({ ...poll, readingStream: true }) &&
    polledStatusEndsTurn({ ...poll, readingStream: true, endSeenBefore: true })
);
check(
  "a page opened during a regenerate leaves out the answer being replaced",
  messagesToOpen([question("q1"), reply], "streaming").length === 1 &&
    messagesToOpen([question("q1"), reply], "complete").length === 2 &&
    messagesToOpen([question("q1"), reply, question("q2")], "streaming").length === 3
);

check(
  "empty new chat requests post-paint composer focus",
  shouldAutoFocusNewChatComposer(undefined, 0, false)
);
check(
  "existing conversation does not request mobile autofocus",
  !shouldAutoFocusNewChatComposer("conversation-1", 0, false)
);
check(
  "hydrated messages do not request new-chat autofocus",
  !shouldAutoFocusNewChatComposer(undefined, 1, false)
);
check(
  "pending onboarding suppresses new-chat autofocus",
  !shouldAutoFocusNewChatComposer(undefined, 0, true)
);

const savedAnswer = {
  id: 7, role: "assistant", content: "Saved", sourcesJson: [], versionsJson: [{ text: "Saved", sources: [] }], detailsJson: null,
};
check(
  "a saved answer keeps its text, sources and versions",
  JSON.stringify(toChatMessage(savedAnswer)) ===
    '{"id":"7","role":"assistant","parts":[{"type":"text","text":"Saved"}],"metadata":{"sources":[],"versions":[{"text":"Saved","sources":[]}]}}'
);

const preservedPages = mergeRefreshedConversationFirstPage(
  [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }],
  [{ id: "new" }, { id: "1" }],
  2
);
check(
  "first-page refresh preserves already loaded conversation pages",
  preservedPages.map((conversation) => conversation.id).join(",") ===
    "new,1,2,3,4"
);
check(
  "first-page refresh replaces an unloaded single page",
  mergeRefreshedConversationFirstPage(
    [{ id: "1" }, { id: "2" }],
    [{ id: "new" }, { id: "1" }],
    2
  )
    .map((conversation) => conversation.id)
    .join(",") === "new,1"
);

async function finish() {
  const encodedResumeText = await new Response(
    new ReadableStream<string>({
      start(controller) {
        controller.enqueue("data: resumed\n\n");
        controller.close();
      },
    }).pipeThrough(new TextEncoderStream())
  ).text();
  check(
    "resumed string chunks are encoded for a native Response body",
    encodedResumeText === "data: resumed\n\n"
  );

  // Sidebar conversation list
  const row = (id: string, updatedAt: string, title: string | null = id) => ({ id, title, updatedAt });
  check(
    "next page skips conversations already listed",
    mergeConversationPages([row("a", "2026-01-03"), row("b", "2026-01-02")], [row("b", "2026-01-02"), row("c", "2026-01-01")])
      .map((c) => c.id).join() === "a,b,c"
  );
  const listed = [row("a", "2026-01-03T00:00:00Z"), row("b", "2026-01-02T00:00:00Z")];
  check(
    "an update for a new conversation adds it on top",
    upsertConversationItem(listed, { id: "n", updatedAt: "2026-01-01T00:00:00Z" })
      .map((c) => `${c.id}:${c.title}`).join() === "n:null,a:a,b:b"
  );
  const bumped = upsertConversationItem(listed, { id: "b", generationStatus: "streaming", updatedAt: "2026-01-04T00:00:00Z" });
  check(
    "an update re-sorts by updatedAt and keeps untouched fields",
    bumped.map((c) => c.id).join() === "b,a" && bumped[0].title === "b" && bumped[0].generationStatus === "streaming"
  );
  check(
    "an explicit null title clears it",
    upsertConversationItem(listed, { id: "a", title: null, updatedAt: "2026-01-03T00:00:00Z" })[0].title === null
  );
  const day = 24 * 60 * 60 * 1000;
  const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
  const groups = groupConversationsByAge(
    [row("t", at(0.5)), row("w", at(3)), row("m", at(20)), row("o", at(40)), row("o2", at(90))],
    { today: "Today", thisWeek: "Week", thisMonth: "Month", older: "Older" },
    now
  );
  check(
    "conversations group by age",
    groups.map((g) => `${g.key}=${g.items.map((c) => c.id).join("+")}`).join() ===
      "today=t,this-week=w,this-month=m,older=o+o2"
  );
  check(
    "empty age groups are dropped",
    groupConversationsByAge([row("o", at(40))], { today: "", thisWeek: "", thisMonth: "", older: "" }, now)
      .map((g) => g.key).join() === "older"
  );

  // Failed-turn error card
  check("429 body is a quota error", chatErrorKind(new Error('{"error":"Rate limit exceeded"}'), true) === "quota");
  check("409 body is a busy error", chatErrorKind(new Error("A response is already being generated"), true) === "busy");
  check("fetch failure is a network error", chatErrorKind(new TypeError("Failed to fetch"), true) === "network");
  check("any error while offline is a network error", chatErrorKind(new Error("boom"), false) === "network");
  check("masked stream error is generic", chatErrorKind(new Error("An error occurred."), true) === "generic");
  check("no error is generic", chatErrorKind(undefined, false) === "generic");

  // The status row, chunk by chunk: the installed SDK fed with what /api/chat sends.
  // From the send to the first visible text it must be there after every state change.
  const progress = (data: object): UIMessageChunk => ({ type: "data-chat-progress", data, transient: true });
  const opening: UIMessageChunk[] = [
    progress({ phase: "queued", conversationId: "c1", turnId: "t1" }),
    progress({ phase: "drafting" }),
    { type: "start", messageId: "answer" },
    { type: "start-step" },
  ];
  const search: UIMessageChunk[] = [
    { type: "tool-input-start", toolCallId: "s1", toolName: "semantic_search" },
    { type: "tool-input-available", toolCallId: "s1", toolName: "semantic_search", input: {} },
    progress({ phase: "tools", toolName: "semantic_search" }),
    { type: "tool-output-available", toolCallId: "s1", output: {} },
    progress({ phase: "drafting", toolCompleted: true }),
    { type: "message-metadata", messageMetadata: { sources: [] } },
    { type: "finish-step" },
    { type: "start-step" },
  ];
  const answer: UIMessageChunk[] = [
    { type: "reasoning-start", id: "r" },
    { type: "reasoning-delta", id: "r", delta: "hmm" },
    { type: "reasoning-end", id: "r" },
    { type: "text-start", id: "x" },
    { type: "text-delta", id: "x", delta: "\n\n" },
    { type: "text-delta", id: "x", delta: "Answer" },
    { type: "text-end", id: "x" },
    { type: "finish-step" },
    { type: "finish" },
  ];
  const walkTurn = async (label: string, before: UIMessage[], chunks: UIMessageChunk[], run: (chat: Chat<UIMessage>) => Promise<void>) => {
    const stream = async () =>
      new ReadableStream<UIMessageChunk>({
        async start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk);
            await new Promise((resolve) => setTimeout(resolve, 1));
          }
          controller.close();
        },
      });
    const chat = new Chat<UIMessage>({
      messages: before,
      transport: { sendMessages: stream, reconnectToStream: stream },
    });
    const seen: string[] = [];
    const look = () => {
      const last = chat.messages.at(-1);
      const hasText =
        last?.role === "assistant" && last.parts.some((part) => part.type === "text" && part.text.trim() !== "");
      const shown = shouldShowPendingAssistant(chat.messages, true);
      if (shown === hasText) seen.push(`${chat.status}/${last?.role}/${shown ? "row over text" : "no row"}`);
    };
    chat["~registerMessagesCallback"](look);
    chat["~registerStatusCallback"](look);
    await run(chat);
    check(`status row holds until text: ${label}${seen.length ? ` [${[...new Set(seen)].join(", ")}]` : ""}`,
      seen.length === 0 && !shouldShowPendingAssistant(chat.messages, true));
  };
  const send = (chat: Chat<UIMessage>) => chat.sendMessage();
  await walkTurn("first message, no search", [question("q1")], [...opening, ...answer], send);
  await walkTurn("later message, with a search", [question("q1"), reply, question("q2")], [...opening, ...search, ...answer], send);
  await walkTurn("regenerate", [question("q1"), reply], [...opening, ...answer], (chat) => chat.regenerate({ messageId: "old" }));
  await walkTurn("reload in the middle of a turn", [question("q1")], [...opening, ...answer], (chat) => chat.resumeStream());

  // A regenerate of the second answer, through the installed SDK.
  const runRegenerate = async (sendMessages: () => Promise<ReadableStream<UIMessageChunk>>) => {
    const chat = new Chat<UIMessage>({
      messages: [question("q1"), { ...reply, id: "a1" }, question("q2"), reply],
      transport: { sendMessages, reconnectToStream: async () => null },
    });
    await chat.regenerate({ messageId: "old" });
    return chat.messages;
  };
  const regenerated = await runRegenerate(async () =>
    new ReadableStream<UIMessageChunk>({
      start(controller) {
        [...opening, ...answer].forEach((chunk) => controller.enqueue(chunk));
        controller.close();
      },
    })
  );
  check("a regenerate records its new answer, which has another id", regeneratedAnswer(regenerated)?.id === "answer");
  const refused = await runRegenerate(async () => {
    throw new Error('{"error":"Rate limit exceeded"}');
  });
  check(
    "a refused regenerate does not take the previous question's answer for its own",
    refused.map((message) => message.id).join() === "q1,a1,q2" && regeneratedAnswer(refused) === undefined
  );

  // Answer versions
  const v = (text: string) => ({ text, sources: [] });
  const byPosition = assistantVersionsByPosition(
    [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "u2", role: "user" },
      { id: "client-a2", role: "assistant" },
      { id: "a3", role: "assistant" },
    ],
    [[v("one"), v("one b")], [v("two")], []]
  );
  check(
    "stored versions follow assistant position, skipping empty lists",
    Object.keys(byPosition).join() === "a1,client-a2" && byPosition["client-a2"][0].text === "two"
  );
  check(
    "a regeneration appends to known versions",
    withRegeneratedVersion([v("one"), v("two")], v("ignored"), v("three")).map((x) => x.text).join() === "one,two,three"
  );
  check(
    "a first regeneration keeps the answer it replaced",
    withRegeneratedVersion(undefined, v("old"), v("new")).map((x) => x.text).join() === "old,new" &&
      withRegeneratedVersion([], v("old"), v("new")).length === 2
  );

  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
}

void finish().catch((error) => {
  console.error(error);
  process.exit(1);
});
