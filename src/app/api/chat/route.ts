import { AsyncResource } from "node:async_hooks";
import { getViewer, isGuestId } from "@/lib/auth/guest";
import { after } from "next/server";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  generateId,
  gateway,
  isStepCount,
  smoothStream,
  toUIMessageStream,
  ToolChoiceViolationError,
} from "ai";
import { eq, and, asc, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, messages, type Conversation } from "@/lib/db/schema";
import {
  buildSystemPrompt,
  buildUserMessage,
  coerceResponseStyle,
} from "@/lib/rag/system-prompt";
import { getUserPreferences } from "@/lib/db/user-settings";
import { activeGuardrails } from "@/lib/guardrails/active";
import { deriveConversationTitle } from "@/lib/rag/cache";
import { createRagTools } from "@/lib/rag/tools";
import { preloadReferencedVerses } from "@/lib/scripture/auto-detect";
import { studyCalendar, todayIn } from "@/lib/study-lessons";
import { getVerseStore } from "@/lib/scripture/verse-store";
import { createLatencyTrace, withToolTiming } from "@/lib/observability/latency";
import { getIndexLanguage } from "@/lib/rag/language-routing";
import { isVerseTableEnabled, retrievalFlagsSignature } from "@/lib/rag/flags";
import { MAX_CHAT_STEPS, keepTextOnToolChoiceViolation, prepareChatToolStep } from "@/lib/rag/tool-loop-policy";
import { badRequestFromZod, chatRequestSchema } from "@/lib/api/validation";
import {
  createMemoryTools,
  getUserMemoryBrief,
} from "@/lib/memory/conversation-memory";
import { getSessionEntitlements, maxResponseSources } from "@/lib/billing/entitlements";
import { buildChatHistory, createAnswerSources, fitFixedChunks } from "@/lib/chat/history";
import {
  isChatGenerationActive,
  isChatGenerationStale,
  matchesChatGenerationSnapshot,
  resolvePersistedUserTurn,
} from "@/lib/chat/generation";
import {
  getChatStreamContext,
} from "@/lib/chat/resumable-stream";
import { getChatRateLimiter, rateLimitedResponse } from "@/lib/chat/rate-limit";
import {
  claimGeneration,
  completeGenerationUpdates,
  markGenerationError,
  ownedActiveTurn,
  recoverStaleGeneration,
  releasePendingInitialTurn as releasePendingTurn,
} from "@/lib/chat/turn-store";
import { sendAnswerReady } from "@/lib/push/answer-ready";
import { attachEarlyVotes, isAnswer } from "@/lib/chat/feedback";
import { extractCitationMarkers } from "@/lib/rag/citation-markers";
import {
  findRegenerateTarget,
  gatewayDetails,
  getToolNames,
  toRetrievalToolEvent,
  usageDetails,
  userTurnIndexBefore,
} from "@/lib/chat/turn";
import { safeError } from "@/lib/safe-error";
import { ALL_SOURCES } from "@/lib/types";
import type {
  AssistantVersion,
  ChatProgressData,
  SourceChunk,
  MessageDetails,
  RetrievalToolEvent,
} from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 180;

// The chunk types AI SDK v6 passed to streamText's onChunk.
const V6_ON_CHUNK_TYPES = new Set([
  "text-delta",
  "reasoning-delta",
  "source",
  "tool-call",
  "tool-input-start",
  "tool-input-delta",
  "tool-result",
  "raw",
]);
const DEFAULT_MAX_OUTPUT_TOKENS = 6000;
const MAX_RETRIEVAL_CALLS = 2;

const getPositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const CHAT_MODEL = process.env.CHAT_MODEL ?? "deepseek/deepseek-v4.1-flash";
const MAX_OUTPUT_TOKENS = getPositiveInt(
  process.env.CHAT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS
);

export async function POST(req: Request) {
  // A counted request that ends with no answer gives its message back. Failures while
  // streaming do it in `answerChat`.
  let giveBack = async () => {};
  try {
    const response = await answerChat(req, (counted) => (giveBack = counted));
    if (!response.ok) await giveBack();
    return response;
  } catch (error) {
    await giveBack();
    throw error;
  }
}

async function answerChat(req: Request, onCounted: (giveBack: () => Promise<void>) => void) {
  const startTime = Date.now();
  // High-resolution clock for the latency trace (independent phase durations +
  // milestones). `startTime` (wall clock) is kept for the legacy latencyMs field.
  const latency = createLatencyTrace(performance.now());
  // ── 1. Auth ──────────────────────────────────────────────────────────────
  const { userId } = await latency.phase("auth", () => getViewer());
  if (!userId) {
    return new Response("Unauthorized", { status: 401 });
  }

  // ── 2. Parse body ─────────────────────────────────────────────────────────
  const parsedBody = chatRequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsedBody.success) {
    return badRequestFromZod(parsedBody.error);
  }

  const {
    messages: uiMessages = [],
    conversationId,
    language: uiLanguage,
    sources: requestedSources,
    responseStyle: requestedResponseStyle,
    topK,
    fixedChunks,
    regenerateQuestion,
    trigger,
    messageId,
    versionCount,
    persistedUserMessageId,
  } = parsedBody.data;

  // Early gates that reject the request free the first turn's pending marker.
  const releasePendingInitialTurn = () =>
    releasePendingTurn(conversationId, persistedUserMessageId, userId);

  const entitlements = await latency.phase("entitlements", () =>
    getSessionEntitlements(userId)
  );
  const effectiveTopK = Math.min(topK, entitlements.limits.maxTopK);
  const maxSources = maxResponseSources(entitlements.isPro);
  // "Super" (every namespace) is a signed-in feature; guests stay on the standard set.
  const sources =
    entitlements.plan === "guest"
      ? requestedSources.filter((source) => ALL_SOURCES.includes(source))
      : requestedSources;

  // Only the trigger marks a regenerate: "Try again" resends the history with the
  // last message's id as a submit, and must answer that question as a new turn.
  const isRegenerateRequest = trigger === "regenerate-message";

  // A page left behind names an answer that was regenerated elsewhere: refused before it
  // counts against the limit. A missing chat goes on to its 404.
  const db = getDb();
  const answerChanged = () => Response.json({ error: "answer_changed" }, { status: 409 });
  if (isRegenerateRequest && conversationId && messageId) {
    const [found] = await db
      .select({ answerId: messages.id, versions: sql<number | null>`jsonb_array_length(${messages.versionsJson})` })
      .from(conversations)
      .leftJoin(messages, and(eq(messages.conversationId, conversations.id), isAnswer(String(messageId))))
      .where(and(eq(conversations.id, conversationId), eq(conversations.clerkUserId, userId)));
    if (found && (found.answerId === null || (versionCount && versionCount !== (found.versions || 1)))) {
      return answerChanged();
    }
  }

  let giveBack = async () => {};
  const limitChatRequest = getChatRateLimiter(entitlements);
  if (limitChatRequest) {
    const rateLimitResult = await latency
      .phase("ratelimit", () => limitChatRequest(req, userId))
      .catch(async (error) => {
        await releasePendingInitialTurn();
        throw error;
      });
    if (!rateLimitResult.success) {
      await releasePendingInitialTurn();
      return rateLimitedResponse(rateLimitResult, entitlements);
    }
    giveBack = rateLimitResult.giveBack;
    onCounted(giveBack);
  }

  // Extract latest user question from UIMessage parts (AI SDK v6 format)
  const lastMessage = uiMessages.at(-1);
  let question: string =
    lastMessage?.parts?.find((p: { type: string }) => p.type === "text")?.text ??
    lastMessage?.content ??
    regenerateQuestion ??
    "";

  // ── 3. Source selection (no eager retrieval) ─────────────────────────────
  // Retrieval is delegated to RAG tools (`semantic_search`,
  // `lookup_scripture_passage`, `search_conference_talks`). The model decides
  // which retrieval path is appropriate for the question and runs it exactly
  // once per turn — eliminating the previous double-retrieval (eager + tool).
  // The only path that still bypasses tools is the "fixed chunks" regenerate
  // case, where the user explicitly wants to reuse previously retrieved
  // sources.
  const hasFixedChunks =
    Array.isArray(fixedChunks) && fixedChunks.length > 0;
  const validatedFixedChunks: SourceChunk[] = hasFixedChunks
    ? fitFixedChunks(fixedChunks.slice(0, maxSources))
    : [];

  // Chunks injected into the user message: only the fixed-chunks regenerate
  // case; otherwise the model populates the source list by calling tools
  // during streaming.
  // Also the exact verses the question names (`preloadReferencedVerses`, below).
  let initialChunks: SourceChunk[] = hasFixedChunks ? validatedFixedChunks : [];
  const retrievalToolEvents: RetrievalToolEvent[] = [];
  let writeProgress: ((progress: ChatProgressData) => void) | null = null;

  // ── 4. Preamble: ownership gate, then independent reads concurrently ───────
  // The 401/429 gates (auth, ratelimit) already resolved above. We resolve the
  // conversation OWNERSHIP gate next — a single indexed lookup — so a deleted
  // or unowned conversationId returns 404 promptly, before we issue the routing
  // LLM call or the memory/prefs reads (and without one of those failing or
  // stalling and masking the 404; codex review). Everything that depends only
  // on a valid, owned request then runs in one Promise.all instead of a serial
  // await chain, so `preStreamMs` collapses from the sum of those phases toward
  // their max.
  type StoredMessage = {
    id: number;
    role: string;
    content: string;
    sourcesJson: SourceChunk[] | null;
    versionsJson: AssistantVersion[] | null;
    streamId: string | null;
  };

  // Reject an empty new-chat question before doing any work or writes.
  if (!conversationId && !question.trim()) {
    return new Response("Bad Request: empty question", { status: 400 });
  }

  // Ownership gate: resolve (and 404) before any parallel work. New chats have
  // no conversation to load — they are created below, post-gate.
  let conversation: Conversation | null = null;
  if (conversationId) {
    conversation =
      (await latency
        .phase("convLoad", () =>
          db.query.conversations.findFirst({
            where: and(
              eq(conversations.id, conversationId),
              eq(conversations.clerkUserId, userId)
            ),
          })
        )
        .catch(async (error) => {
          await releasePendingInitialTurn();
          throw error;
        })) ?? null;
    if (!conversation) {
      return new Response("Conversation not found", { status: 404 });
    }
  }

  // Independent reads behind the ownership gate: messages load (only when a
  // conversation exists), memory brief, and user prefs. Global language routing
  // is gone — no per-turn translation LLM call. Retrieval-query translation is
  // now lazy, inside the English-corpus tools, so a no-tool turn pays nothing.
  // The `ownedConversation` const snapshot keeps the closure's non-null narrowing.
  const ownedConversation = conversation;
  const today = todayIn(req.headers.get("x-vercel-ip-timezone"));
  const [storedMessages, memoryBrief, userPreferences, calendar, guardrails] = await Promise.all([
    ownedConversation
      ? latency.phase("messagesLoad", () =>
          db
            .select({
              id: messages.id,
              role: messages.role,
              content: messages.content,
              sourcesJson: messages.sourcesJson,
              versionsJson: messages.versionsJson,
              streamId: sql<string | null>`${messages.detailsJson}->>'streamMessageId'`,
            })
            .from(messages)
            .where(eq(messages.conversationId, ownedConversation.id))
            .orderBy(asc(messages.createdAt), asc(messages.id))
        )
      : Promise.resolve([] as StoredMessage[]),
    // Guests have no memory: don't query for it.
      latency.phase("memoryBrief", () => (isGuestId(userId) ? "" : getUserMemoryBrief(userId))),
    latency.phase("prefs", () => getUserPreferences(userId)),
    latency.phase("calendar", () => studyCalendar(today)),
    latency.phase("guardrails", activeGuardrails),
  ]).catch(async (error) => {
    await releasePendingInitialTurn();
    throw error;
  });

  let targetAssistantMessage: StoredMessage | null = null;
  let createdConversationTitle: string | null = null;

  if (conversationId) {
    if (isRegenerateRequest && messageId) {
      targetAssistantMessage = findRegenerateTarget(storedMessages, messageId);
      if (!targetAssistantMessage) return answerChanged();

      // Fallback question resolution for regenerate requests where transport
      // does not include text in body.messages.
      if (!question.trim()) {
        const userIndex = userTurnIndexBefore(storedMessages, targetAssistantMessage.id);
        if (userIndex >= 0) question = storedMessages[userIndex].content;
      }
    }
  } else {
    const [createdConversation] = await db
      .insert(conversations)
      .values({
        clerkUserId: userId,
        language: uiLanguage,
        sources,
        responseStyle: requestedResponseStyle ?? null,
      })
      .returning();

    conversation = createdConversation;
    createdConversationTitle = deriveConversationTitle(question);
  }

  if (!question.trim()) {
    await releasePendingInitialTurn();
    return new Response("Bad Request: empty question", { status: 400 });
  }

  const { currentMessage: persistedUserMessage, priorMessages: priorStoredMessages } =
    resolvePersistedUserTurn(
      storedMessages,
      isRegenerateRequest ? undefined : persistedUserMessageId,
      question
    );

  if (persistedUserMessageId && !persistedUserMessage) {
    await releasePendingInitialTurn();
    return new Response("Persisted user message not found", { status: 400 });
  }

  if (
    conversation &&
    isChatGenerationStale(
      conversation.generationStatus,
      conversation.generationStartedAt,
      Date.now(),
      conversation.activeTurnId === null
    )
  ) {
    await recoverStaleGeneration(conversation, userId);
  }

  // A first-turn conversation is exposed in the sidebar before /api/chat starts
  // as streaming + activeTurnId=null. Only the request carrying its verified
  // tail user row may turn that pending marker into a server-owned claim.
  const hasPendingInitialTurn =
    !!conversation &&
    !isRegenerateRequest &&
    !!persistedUserMessage &&
    conversation.generationStatus === "streaming" &&
    conversation.activeTurnId === null;

  if (
    conversation &&
    isChatGenerationActive(conversation.generationStatus) &&
    !isChatGenerationStale(
      conversation.generationStatus,
      conversation.generationStartedAt,
      Date.now(),
      conversation.activeTurnId === null
    ) &&
    !hasPendingInitialTurn
  ) {
    return new Response("A response is already being generated", { status: 409 });
  }

  const indexLanguage = getIndexLanguage();

  if (!conversation) {
    return new Response("Conversation not found", { status: 404 });
  }

  const turnId = generateId();
  const streamContext = getChatStreamContext();
  const activeStreamId = streamContext ? generateId() : null;
  const claimed = await claimGeneration({
    conversationId: conversation.id,
    userId,
    turnId,
    activeStreamId,
    fromPendingInitialTurn: hasPendingInitialTurn,
  });

  if (!claimed) {
    return new Response("A response is already being generated", { status: 409 });
  }

  const markGenerationErrorSafely = () =>
    markGenerationError(conversation.id, turnId);

  try {
    // Persist this turn's style override only after the generation claim, so a
    // concurrent request that loses the claim cannot mutate the conversation.
    if (
      requestedResponseStyle &&
      requestedResponseStyle !== conversation.responseStyle
    ) {
      await db
        .update(conversations)
        .set({ responseStyle: requestedResponseStyle })
        .where(ownedActiveTurn(conversation.id, turnId));
      conversation.responseStyle = requestedResponseStyle;
    }

  // ── 5. Load conversation history for multi-turn memory ────────────────────
  // This is the key improvement over the Python single-turn RAG:
  // AI sees the conversation history with its sources + fresh RAG context each turn.
  let earlierMessages: StoredMessage[] = [];

  if (conversation) {
    if (!isRegenerateRequest) {
      // Persist the user turn and make the conversation visible in the sidebar
      // before retrieval or model generation can delay the request.
      if (!persistedUserMessage) {
        await latency.phase("userMsgInsert", () =>
          db.insert(messages).values({
            conversationId: conversation!.id,
            role: "user",
            content: question,
          })
        );
      }

      const title = conversation.title ?? deriveConversationTitle(question);
      await db
        .update(conversations)
        .set({ title, updatedAt: new Date() })
        .where(ownedActiveTurn(conversation.id, turnId));
      if (!conversation.title) {
        conversation.title = title;
        createdConversationTitle = title;
      }

      earlierMessages = priorStoredMessages;
    }

    if (isRegenerateRequest && targetAssistantMessage) {
      const priorUserIndex = userTurnIndexBefore(storedMessages, targetAssistantMessage.id);

      // Keep context up to (but not including) the user turn being regenerated.
      if (priorUserIndex > 0) {
        earlierMessages = storedMessages.slice(0, priorUserIndex);
      }
    }
  }
  const history = buildChatHistory(earlierMessages);
  const answerSources = createAnswerSources(history, maxSources);

  // ── 6. Build (optionally) RAG-augmented message ───────────────────────────
  // Verses the user names ("Zac 9:9-11", or "dal 9 all'11" after "Zaccaria 9")
  // are preloaded whole and verse-numbered from scripture_verses; tools stay on.
  // RAG_VERSE_TABLE off (the default): no preload, as before the verse tables.
  if (!hasFixedChunks && isVerseTableEnabled()) {
    const preloaded = await latency.phase("versePreload", () =>
      preloadReferencedVerses({
        question,
        history: earlierMessages.filter((m) => m.role === "user").map((m) => m.content),
        uiLanguage,
        store: getVerseStore(),
      })
    );
    initialChunks = preloaded.slice(0, maxSources);
  }
  answerSources.add(initialChunks);

  // In the default flow `initialChunks` is empty and the model is expected to
  // call a retrieval tool. The regenerate-with-fixed-chunks path injects
  // pre-selected context up front.
  const augmentedQuestion = buildUserMessage(
    question,
    initialChunks,
    {
      uiLanguage,
      memoryBrief,
      calendar,
      codeOf: history.codeOf,
    }
  );

  // Effective response style: per-conversation override → user default → system
  // default. The conversation override (if any) already reflects this turn's
  // requestedResponseStyle, which was persisted above.
  const conversationStyle = conversation?.responseStyle
    ? coerceResponseStyle(conversation.responseStyle)
    : null;
  const effectiveStyle =
    conversationStyle ?? userPreferences.defaultResponseStyle;


  // ── 7. Stream with AI SDK v7 ──────────────────────────────────────────────
  const toolNamesUsed: string[] = [];
  // Chosen here so it can be saved with the answer: the client's message has this id until a reload.
  const streamMessageId = generateId();

  // Wrap every tool's execute to record per-tool name / wall-time / success into
  // the latency trace (covers retrieval tools and memory).
  const chatTools = withToolTiming(
    {
      ...createRagTools({
        language: indexLanguage,
        today,
        sources,
        topK: effectiveTopK,
        initialChunks,
        maxChunks: maxSources,
        // semantic_search calls per turn: one for free/guest. Specific scripture/talk lookups
        // always run; parallel calls split the source cap (see claimChunks).
        maxRetrievalCalls: entitlements.isPro ? MAX_RETRIEVAL_CALLS : 1,
        onSources: answerSources.add,
        codeOf: history.codeOf,
        onProgress: (progress) => {
          // A tool's terminal "tools" event carries its result stats — capture
          // them for the persisted retrieval trace, then forward to the stream.
          if (progress.phase === "tools" && progress.toolName) {
            retrievalToolEvents.push(toRetrievalToolEvent(progress));
          }
          writeProgress?.(progress);
        },
      }),
      ...(conversation && !isGuestId(userId)
        ? createMemoryTools({
            clerkUserId: userId,
          })
        : {}),
    },
    latency.addTool
  );

  // Per-step INCLUSIVE wall time: elapsed since the previous step boundary (or
  // stream start for step 1). onStepEnd fires after in-step tool execution, so
  // this includes tool time, not just model decode. `preStreamMs` is the last
  // thing recorded before streaming.
  let stepIndex = 0;
  let lastStepMark = performance.now();
  latency.milestone("preStreamMs");

  // onEnd can run outside the request's async context (whoever reads the stream drives it),
  // where after() throws. A promise, not a callback: the response may already be closed.
  const keepAlive = AsyncResource.bind((task: Promise<void>) => after(task));

  let wroteText = false;

  const result = streamText({
    model: gateway(CHAT_MODEL),
    // Prompt cache: tools, instructions and history must be the same bytes on every
    // step and turn. What varies (memory brief, calendar, UI language) is in the last message.
    instructions: buildSystemPrompt(effectiveStyle, guardrails),
    messages: [...history.messages, { role: "user", content: augmentedQuestion }],
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    stopWhen: isStepCount(MAX_CHAT_STEPS),
    tools: chatTools,
    prepareStep: ({ steps, messages }) => prepareChatToolStep(steps, hasFixedChunks, messages, question),
    // Keeps the conversation on the provider account that holds its prompt cache.
    providerOptions: { gateway: { sessionId: conversation.id } },
    experimental_transform: [
      keepTextOnToolChoiceViolation,
      answerSources.transform,
      smoothStream({
        delayInMs: 20,
        chunking: "word",
      }),
      // A failure with no text written yet gives the message back. Not in `onError`: it runs
      // before the text has come through the transforms above.
      () =>
        new TransformStream({
          async transform(part, controller) {
            if (part.type === "text-delta" && part.text.trim()) wroteText = true;
            if (part.type === "error" && !wroteText) await giveBack();
            controller.enqueue(part);
          },
        }),
    ],

    onChunk: ({ chunk }) => {
      // First visible-text + tool-call milestones (set-once). The empty
      // tool-decision turn is firstToolCallMs − preStreamMs (the cost we plan to
      // cut); firstToolCallMs → serverFirstTextMs is retrieval + later
      // model work, not the decision itself.
      // v7 also passes boundary parts (start, start-step, finish, …); keep the
      // v6 content-chunk set so the milestone still means first model output.
      if (!V6_ON_CHUNK_TYPES.has(chunk.type)) return;
      latency.milestone("firstModelChunkMs");
      if (chunk.type === "tool-call") {
        latency.milestone("firstToolCallMs");
        writeProgress?.({ phase: "tools", toolName: chunk.toolName });
      }
      if (chunk.type === "text-delta") latency.milestone("serverFirstTextMs");
    },

    onStepEnd: ({ toolCalls, finishReason }) => {
      const nowMark = performance.now();
      latency.addStep({
        index: stepIndex,
        wallMs: Math.round(nowMark - lastStepMark),
        finishReason,
        toolCalls: (toolCalls ?? []).length,
      });
      stepIndex += 1;
      lastStepMark = nowMark;

      // Collect tool names as they execute during streaming
      (toolCalls ?? []).forEach((toolCall) => {
        if (toolCall && typeof toolCall === "object") {
          const { toolName } = toolCall as { toolName?: unknown };
          if (typeof toolName === "string" && toolName.trim() && !toolNamesUsed.includes(toolName)) {
            toolNamesUsed.push(toolName);
          }
        }
      });

      // Tool execution is complete and the next model step is reasoning over
      // the result. Without this transition clients remain misleadingly stuck
      // on "using tools" while the answer is actually being drafted.
      if ((toolCalls ?? []).length > 0) {
        writeProgress?.({ phase: "drafting", toolCompleted: true });
      }
    },

    onError: async ({ error }) => {
      // Not a failed turn if text was written; onEnd fails it when there is none.
      if (ToolChoiceViolationError.isInstance(error)) return;
      await markGenerationErrorSafely();
    },

    onEnd: async ({ usage, finishReason, steps }) => {
      // Persist what streamed: every step's text (onEnd's `text` is only the
      // final step; the prompt asks for no text before tool calls).
      const text = steps.map((step) => step.text).filter(Boolean).join("\n\n");
      try {
      const currentGeneration = await db.query.conversations.findFirst({
        columns: { generationStatus: true, activeTurnId: true },
        // Not by user: a guest may have signed in meanwhile (see ownedActiveTurn).
        where: eq(conversations.id, conversation.id),
      });
      if (
        !currentGeneration ||
        !matchesChatGenerationSnapshot(
          currentGeneration.generationStatus,
          currentGeneration.activeTurnId,
          turnId
        )
      ) {
        return;
      }
      // A blank answer is a failed turn: nothing is saved, and a regenerate keeps the old answer.
      if (!text.trim()) {
        await markGenerationErrorSafely();
        await giveBack();
        return;
      }

      // Generation finished; the cache/DB writes below are not included here.
      latency.milestone("answerReadyMs");
      const latencyTrace = latency.build(
        isRegenerateRequest ? "regenerate" : "generated"
      );
      // Fold each retrieval tool's cache-hit flag onto its timed entry so a
      // single tools[] array carries duration + success + cacheHit.
      if (latencyTrace.tools) {
        for (const event of retrievalToolEvents) {
          const match = latencyTrace.tools.find(
            (t) => t.name === event.toolName && t.cacheHit === undefined
          );
          if (match) match.cacheHit = event.cacheHit;
        }
      }

      // Build details object for persistence
      const details: MessageDetails = {
        streamMessageId,
        ...usageDetails(usage),
        ...gatewayDetails(steps),
        // Zero-token citation check: markers that named no source were removed from the text.
        citations: {
          cited: extractCitationMarkers(text).length,
          outOfRange: answerSources.unresolved,
        },
        latencyMs: Date.now() - startTime,
        model: CHAT_MODEL,
        finishReason,
        toolNames: getToolNames(steps),
        // Retrieval trace: how this turn retrieved (flags + per-tool stats), so
        // real conversations can be mined into the eval gold set.
        retrieval: {
          indexLanguage,
          sources,
          topK: effectiveTopK,
          flags: retrievalFlagsSignature(),
          tools: retrievalToolEvents,
        },
        latency: latencyTrace,
      };

      // Persist assistant response + update conversation metadata.
      const responseSources = answerSources.current();
      const completeConversation = completeGenerationUpdates(conversation.id, turnId);
      let completed: { notifyToken: string | null }[];

      if (isRegenerateRequest && targetAssistantMessage) {
        const existingVersions =
          targetAssistantMessage.versionsJson && targetAssistantMessage.versionsJson.length > 0
            ? targetAssistantMessage.versionsJson
            : [
                {
                  text: targetAssistantMessage.content,
                  sources: targetAssistantMessage.sourcesJson ?? [],
                },
              ];

        const updatedVersions: AssistantVersion[] = [
          ...existingVersions,
          { text, sources: responseSources },
        ];

        [, completed] = await db.batch([
          db
            .update(messages)
            .set({
              content: text,
              sourcesJson: responseSources,
              versionsJson: updatedVersions,
              detailsJson: details,
            })
            .where(eq(messages.id, targetAssistantMessage.id)),
          ...completeConversation,
          attachEarlyVotes(conversation.id, streamMessageId, targetAssistantMessage.id),
        ]);
      } else {
        [, completed] = await db.batch([
          db.insert(messages).values({
            conversationId: conversation.id,
            role: "assistant",
            content: text,
            sourcesJson: responseSources,
            versionsJson: [{ text, sources: responseSources }],
            detailsJson: details,
          }),
          ...completeConversation,
          attachEarlyVotes(conversation.id, streamMessageId),
        ]);
      }
      // Not awaited: the client's finish event must not wait for Google.
      const notifyToken = completed[0]?.notifyToken;
      if (notifyToken) keepAlive(sendAnswerReady(notifyToken, conversation.id));
      } catch (error) {
        await markGenerationErrorSafely();
        if (!text.trim()) await giveBack();
        throw safeError("chat answer save", error);
      }
    },
  });

  let sentSources: SourceChunk[] = [];
  const stream = createUIMessageStream({
    execute: ({ writer }) => {
      writeProgress = (progress) => {
        writer.write({
          type: "data-chat-progress",
          id: "chat-progress",
          data: {
            elapsedMs: Date.now() - startTime,
            ...progress,
          },
          transient: true,
        });
      };

      writeProgress({
        phase: "queued",
        conversationId: conversation.id,
        title: createdConversationTitle ?? conversation.title ?? undefined,
        turnId,
      });
      writeProgress({ phase: "drafting" });

      // toUIMessageStream() is required for AI Elements <Message> component.
      // Include sources in message metadata so the UI can display source cards.
      writer.merge(
        toUIMessageStream({
          stream: result.stream,
          tools: chatTools,
          // Off by default since ai 7.0.17x: a failed tool's error text stays on the server.
          redactToolErrors: true,
          // No client shows it, and with no answer text it would be an answer the refund makes free.
          sendReasoning: false,
          generateMessageId: () => streamMessageId,
          messageMetadata: ({ part }) => {
            // Send the sources as soon as a tool step has retrieved them, or the
            // text cites one of an earlier answer, so the citation chips render
            // while the answer text is still streaming.
            if (part.type === "finish-step" || part.type === "text-delta") {
              const sources = answerSources.current();
              if (sources === sentSources || sources.length === 0) return undefined;
              sentSources = sources;
              return { sources };
            }
            if (part.type === "finish") {
              const details: MessageDetails = {
                ...usageDetails(part.totalUsage),
                latencyMs: Date.now() - startTime,
                model: CHAT_MODEL,
                finishReason: part.finishReason,
                toolNames: toolNamesUsed,
              };
              return { sources: answerSources.current(), details };
            }
            return undefined;
          },
        })
      );
    },
    generateId,
    // A dropped model connection breaks the stream: no error part, only this.
    onError: () => {
      if (!wroteText) keepAlive(giveBack());
      // Else the chat stays "generating". Only a turn still streaming is marked.
      keepAlive(markGenerationErrorSafely());
      return "An error occurred."; // The default text.
    },
    onFinish: () => {
      writeProgress = null;
    },
  });

  if (!streamContext || !activeStreamId) {
    // Keep the model stream alive after a browser disconnect even when Redis is
    // unavailable. Returning to the conversation then polls the persisted state.
    after(Promise.resolve(result.consumeStream()));
  }

  let streamSetupPromise: Promise<void> | null = null;
  const response = createUIMessageStreamResponse({
    stream,
    consumeSseStream:
      streamContext && activeStreamId
        ? ({ stream: sseStream }) => {
            streamSetupPromise = streamContext
              .createNewResumableStream(activeStreamId, () => sseStream)
              .then(() => undefined);
            return streamSetupPromise;
          }
        : undefined,
  });

  if (streamSetupPromise) await streamSetupPromise;
  return response;
  } catch (error) {
    await markGenerationErrorSafely();
    throw safeError("chat turn", error);
  }
}
