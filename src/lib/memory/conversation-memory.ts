import { generateObject, gateway, tool } from "ai";
import { and, desc, eq, gte, isNull, lt, notLike, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { isGuestId } from "@/lib/auth/guest";
import { errorSummary, safeError } from "@/lib/safe-error";
import {
  conversations,
  conversationMemories,
  messages,
  userMemoryPeriods,
  userMemoryProfiles,
} from "@/lib/db/schema";

type MemoryCadence = "weekly" | "monthly";
type ConversationRefreshStatus = "updated" | "skipped" | "empty" | "failed";

interface RecordPersonalMemoryInput {
  clerkUserId: string;
  summary: string;
  preferences?: string[];
  facts?: string[];
  feedbackPatterns?: string[];
  occurredAt?: Date;
}

interface RecordFeedbackMemoryInput {
  clerkUserId: string;
  feedback: "up" | "down";
  comment: string | null;
  question: string | null;
  answerText: string | null;
}

const DEFAULT_MEMORY_MODEL = "deepseek/deepseek-v4.1-flash";
const MEMORY_MODEL = process.env.MEMORY_MODEL ?? process.env.CHAT_MODEL ?? DEFAULT_MEMORY_MODEL;
const MEMORY_ENABLED = process.env.CHAT_MEMORY_ENABLED !== "false";
const MEMORY_PERIOD_REFRESH_HOURS = getPositiveInt(
  process.env.CHAT_MEMORY_PERIOD_REFRESH_HOURS,
  24
);
const MAX_MEMORY_CONTEXT_CHARS = getPositiveInt(
  process.env.CHAT_MEMORY_CONTEXT_CHARS,
  3500
);
const MAX_MEMORY_BRIEF_CHARS = getPositiveInt(
  process.env.CHAT_MEMORY_BRIEF_CHARS,
  700
);
const MAX_SUMMARY_INPUT_CHARS = 8000;
// Far above the longest valid reply (under 4K tokens), with room for reasoning.
const MEMORY_MAX_OUTPUT_TOKENS = 8000;
const MANUAL_REFRESH_CONVERSATION_LIMIT = getPositiveInt(
  process.env.CHAT_MEMORY_MANUAL_CONVERSATION_LIMIT,
  20
);
const MANUAL_REFRESH_MESSAGE_LIMIT = getPositiveInt(
  process.env.CHAT_MEMORY_MANUAL_MESSAGE_LIMIT,
  40
);
const CRON_REFRESH_CONVERSATION_LIMIT = getPositiveInt(
  process.env.CHAT_MEMORY_CRON_CONVERSATION_LIMIT,
  20
);
// The cron runs daily; a user is looked at once a week. Half a day short of 7 days, so the
// run at the same hour a week later still finds them due.
const CRON_REFRESH_AFTER_MS = 6.5 * 24 * 60 * 60 * 1000;
// No new user starts after this: what is left of the route's 180s is for the one running.
const CRON_START_BUDGET_MS = 90_000;

// No defaults: a missing key must fail, not become "" or [] (strict providers
// also require every key). No maximums either: an answer a bit too long is
// clamped on write, not thrown away. An empty summary fails, so it is logged and
// never written over saved memory.
export const periodSummarySchema = z.object({
  summary: z.string().trim().min(1),
});

const memoryItems = z.array(z.string().trim().min(1));

export const feedbackMemorySchema = z.object({
  profileSummary: z.string(),
  preferences: memoryItems,
  feedbackPatterns: memoryItems,
});

export const conversationMemorySchema = z.object({
  summary: z.string().trim().min(1),
  topics: memoryItems,
  preferences: memoryItems,
  facts: memoryItems,
  feedbackPatterns: memoryItems,
});

type Db = ReturnType<typeof getDb>;
type Model = Parameters<typeof generateObject>[0]["model"];

function getPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}

function compactItems(items: string[], maxItems: number, maxLength = 160): string[] {
  const seen = new Set<string>();
  const compacted: string[] = [];

  for (const item of items) {
    const trimmed = truncate(item.trim().replace(/\s+/g, " "), maxLength);
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    compacted.push(trimmed);
    if (compacted.length >= maxItems) break;
  }

  return compacted;
}

function getPeriodBounds(now: Date, cadence: MemoryCadence) {
  if (cadence === "monthly") {
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return { periodStart, periodEnd };
  }

  const periodStart = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  ));
  const mondayOffset = (periodStart.getUTCDay() + 6) % 7;
  periodStart.setUTCDate(periodStart.getUTCDate() - mondayOffset);
  const periodEnd = new Date(periodStart);
  periodEnd.setUTCDate(periodEnd.getUTCDate() + 7);
  return { periodStart, periodEnd };
}

function shouldRefreshPeriod(refreshedAt: Date | null): boolean {
  if (!refreshedAt) return true;
  return Date.now() - refreshedAt.getTime() > MEMORY_PERIOD_REFRESH_HOURS * 60 * 60 * 1000;
}

function mergeSummary(existing: string | null | undefined, incoming: string, maxLength: number): string {
  const cleanIncoming = incoming.trim().replace(/\s+/g, " ");
  if (!cleanIncoming) return existing ?? "";
  if (!existing) return truncate(cleanIncoming, maxLength);
  if (existing.toLocaleLowerCase().includes(cleanIncoming.toLocaleLowerCase())) {
    return truncate(existing, maxLength);
  }

  return truncate(`${cleanIncoming}\n${existing}`, maxLength);
}

async function loadProfile(clerkUserId: string, db = getDb()) {
  return db.query.userMemoryProfiles.findFirst({
    where: eq(userMemoryProfiles.clerkUserId, clerkUserId),
  });
}

async function loadConversationMemoryInput({
  clerkUserId,
  limit,
  periodStart,
  periodEnd,
  db = getDb(),
}: {
  clerkUserId: string;
  limit: number;
  periodStart?: Date;
  periodEnd?: Date;
  db?: Db;
}) {
  const where = periodStart && periodEnd
    ? and(
        eq(conversations.clerkUserId, clerkUserId),
        gte(conversations.updatedAt, periodStart),
        lt(conversations.updatedAt, periodEnd)
      )
    : eq(conversations.clerkUserId, clerkUserId);

  const recentConversations = await db
    .select({
      id: conversations.id,
      title: conversations.title,
      language: conversations.language,
      updatedAt: conversations.updatedAt,
    })
    .from(conversations)
    .where(where)
    .orderBy(desc(conversations.updatedAt))
    .limit(limit);

  // The user's questions only: long answers would fill the prompt's cap, and they say little
  // about the user.
  const messagesPerConversation = await Promise.all(
    recentConversations.map((conversation) =>
      db
        .select({ content: messages.content })
        .from(messages)
        .where(and(eq(messages.conversationId, conversation.id), eq(messages.role, "user")))
        .orderBy(desc(messages.createdAt))
        .limit(MANUAL_REFRESH_MESSAGE_LIMIT)
    )
  );

  const sections: string[] = [];
  let messagesIncluded = 0;

  for (let index = 0; index < recentConversations.length; index += 1) {
    const conversation = recentConversations[index];
    const storedMessages = messagesPerConversation[index];
    if (storedMessages.length === 0) continue;

    messagesIncluded += storedMessages.length;
    sections.push([
      `Conversation: ${conversation.title || "Untitled conversation"}`,
      `Language: ${conversation.language}`,
      `Updated: ${conversation.updatedAt.toISOString()}`,
      formatMessagesForMemory(storedMessages),
    ].join("\n"));
  }

  return {
    conversations: recentConversations,
    conversationIds: recentConversations.map((conversation) => conversation.id),
    latestConversationAt: recentConversations[0]?.updatedAt ?? null,
    messagesIncluded,
    sections,
  };
}

// ponytail: db/model are parameters only so the test can pass fakes.
export async function refreshPeriodSummary(
  clerkUserId: string,
  cadence: MemoryCadence,
  now: Date,
  options: { force?: boolean } = {},
  db = getDb(),
  model: Model = gateway(MEMORY_MODEL)
) {
  if (!MEMORY_ENABLED) return false;

  const { periodStart, periodEnd } = getPeriodBounds(now, cadence);
  const existing = await db.query.userMemoryPeriods.findFirst({
    where: and(
      eq(userMemoryPeriods.clerkUserId, clerkUserId),
      eq(userMemoryPeriods.cadence, cadence)
    ),
  });

  if (existing?.summary && !options.force && !shouldRefreshPeriod(existing.refreshedAt)) {
    return false;
  }

  // Reaches back past the period's start to what no rollup has seen yet: the cron can reach a
  // user on any weekday, so their last week's chats may still be waiting.
  const since = new Date(Math.min(
    periodStart.getTime(),
    existing?.refreshedAt.getTime() ?? now.getTime() - 7 * 24 * 60 * 60 * 1000
  ));
  const input = await loadConversationMemoryInput({
    clerkUserId,
    limit: 50,
    periodStart: since,
    periodEnd,
    db,
  });

  if (!input.latestConversationAt || input.sections.length === 0) return false;
  // Nothing new since the saved rollup: no model call.
  if (existing?.summary && !options.force && input.latestConversationAt <= existing.refreshedAt) {
    return false;
  }

  const prompt = [
    `Update the ongoing ${cadence} memory rollup for a personal LDS RAG assistant.`,
    "Preserve useful durable information from the existing rollup, add new recurring interests and preferences, and remove stale details when contradicted.",
    "Do not include private speculation. Do not quote full source text. Keep it useful for future personalization.",
    `Period: ${since.toISOString()} to ${periodEnd.toISOString()}`,
    "Existing rollup:",
    existing?.summary || "(none)",
    "Recent conversations in this period (the user's questions only; newest first, both chats and the questions in each):",
    input.sections.join("\n\n---\n\n"),
  ].join("\n\n");

  let object: z.infer<typeof periodSummarySchema>;
  try {
    const result = await generateObject({
      model,
      schema: periodSummarySchema,
      maxOutputTokens: MEMORY_MAX_OUTPUT_TOKENS,
      // The keys are named here too: some hosts never pass the schema to the model.
      instructions: "You write concise durable memory summaries for personalization. Reply with one JSON object with exactly this key: summary (string, at most 1800 characters).",
      prompt: truncate(prompt, MAX_SUMMARY_INPUT_CHARS),
    });
    object = result.object;
  } catch (error) {
    console.error("Failed to refresh memory period summary", {
      clerkUserId,
      cadence,
      error: errorSummary(error),
    });
    return false;
  }

  const summary = truncate(object.summary, 1800);

  await db
    .insert(userMemoryPeriods)
    .values({
      clerkUserId,
      cadence,
      periodStart,
      periodEnd,
      summary,
      conversationRefsJson: input.conversationIds,
      refreshedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        userMemoryPeriods.clerkUserId,
        userMemoryPeriods.cadence,
      ],
      set: {
        periodStart,
        periodEnd,
        summary,
        conversationRefsJson: input.conversationIds,
        refreshedAt: now,
        updatedAt: now,
      },
    })
    .catch((error) => {
      throw safeError("memory write", error);
    });

  return true;
}

export async function getUserMemoryContext(clerkUserId: string): Promise<string> {
  if (!MEMORY_ENABLED) return "";

  const db = getDb();
  const [profile, periods, recentConversationMemory] = await Promise.all([
    loadProfile(clerkUserId),
    db
      .select({ cadence: userMemoryPeriods.cadence, summary: userMemoryPeriods.summary })
      .from(userMemoryPeriods)
      .where(eq(userMemoryPeriods.clerkUserId, clerkUserId))
      .orderBy(desc(userMemoryPeriods.periodStart))
      .limit(2),
    db.query.conversationMemories.findFirst({
      where: eq(conversationMemories.clerkUserId, clerkUserId),
    }),
  ]);

  const sections: string[] = [];

  if (profile?.profileSummary || profile?.preferencesJson.length || profile?.factsJson.length) {
    sections.push("User memory profile:");
    if (profile.profileSummary) sections.push(truncate(profile.profileSummary, 900));
    if (profile.preferencesJson.length) {
      sections.push(`Preferences: ${profile.preferencesJson.slice(0, 10).join("; ")}`);
    }
    if (profile.factsJson.length) {
      sections.push(`Stable user facts: ${profile.factsJson.slice(0, 10).join("; ")}`);
    }
    if (profile.feedbackPatternsJson.length) {
      sections.push(`Feedback patterns: ${profile.feedbackPatternsJson.slice(0, 8).join("; ")}`);
    }
  }

  const usefulPeriods = periods.filter((period) => period.summary.trim());
  if (usefulPeriods.length) {
    sections.push("Rolling memory summaries:");
    sections.push(
      usefulPeriods
        .map((period) => `- ${period.cadence}: ${truncate(period.summary, 700)}`)
        .join("\n")
    );
  }

  if (recentConversationMemory?.summary.trim()) {
    sections.push("Recent conversations memory:");
    const topics = recentConversationMemory.topicsJson.length
      ? ` Topics: ${recentConversationMemory.topicsJson.slice(0, 8).join(", ")}.`
      : "";
    sections.push(`${truncate(recentConversationMemory.summary, 900)}${topics}`);
  }

  if (sections.length === 0) return "";

  return truncate(
    [
      "Long-term personalization memory:",
      "Use this subtly to adapt tone, depth, source choices, and follow-up assumptions. Do not treat memory as doctrinal evidence; continue grounding factual claims in retrieved sources.",
      sections.join("\n"),
    ].join("\n\n"),
    MAX_MEMORY_CONTEXT_CHARS
  );
}

export async function getUserMemoryBrief(
  clerkUserId: string
): Promise<string> {
  if (!MEMORY_ENABLED) return "";

  const db = getDb();
  const [profile, periods, recentConversationMemory] = await Promise.all([
    loadProfile(clerkUserId),
    db
      .select({ summary: userMemoryPeriods.summary })
      .from(userMemoryPeriods)
      .where(eq(userMemoryPeriods.clerkUserId, clerkUserId))
      .orderBy(desc(userMemoryPeriods.periodStart))
      .limit(2),
    db.query.conversationMemories.findFirst({
      where: eq(conversationMemories.clerkUserId, clerkUserId),
    }),
  ]);

  const hasMemory = Boolean(
    profile?.profileSummary.trim() ||
      profile?.preferencesJson.length ||
      profile?.factsJson.length ||
      profile?.feedbackPatternsJson.length ||
      periods.some((period) => period.summary.trim()) ||
      recentConversationMemory?.summary.trim()
  );

  if (!hasMemory) return "";

  const hints: string[] = [];
  if (profile?.preferencesJson.length) {
    hints.push(`Preferences: ${profile.preferencesJson.slice(0, 3).join("; ")}`);
  }
  if (profile?.feedbackPatternsJson.length) {
    hints.push(`Feedback: ${profile.feedbackPatternsJson.slice(0, 2).join("; ")}`);
  }
  if (recentConversationMemory?.topicsJson.length) {
    hints.push(`Recent topics: ${recentConversationMemory.topicsJson.slice(0, 5).join(", ")}`);
  }

  return truncate(
    [
      "Personalization memory is available but intentionally summarized to save tokens.",
      hints.length ? hints.join("\n") : "Use it only when relevant to tone, continuity, or explicit user preferences.",
      "Call read_personal_memory when the current turn would benefit from the full saved memory. Memory is not doctrinal evidence; continue grounding factual claims in retrieved sources.",
    ].join("\n"),
    MAX_MEMORY_BRIEF_CHARS
  );
}

export async function getUserMemorySnapshot(clerkUserId: string) {
  const db = getDb();
  const [profile, periods, recentConversationMemory] = await Promise.all([
    loadProfile(clerkUserId),
    db
      .select({
        id: userMemoryPeriods.id,
        cadence: userMemoryPeriods.cadence,
        periodStart: userMemoryPeriods.periodStart,
        periodEnd: userMemoryPeriods.periodEnd,
        summary: userMemoryPeriods.summary,
        conversationRefsJson: userMemoryPeriods.conversationRefsJson,
        refreshedAt: userMemoryPeriods.refreshedAt,
      })
      .from(userMemoryPeriods)
      .where(eq(userMemoryPeriods.clerkUserId, clerkUserId))
      .orderBy(desc(userMemoryPeriods.periodStart))
      .limit(2),
    db.query.conversationMemories.findFirst({
      where: eq(conversationMemories.clerkUserId, clerkUserId),
    }),
  ]);

  return {
    profile: profile
      ? {
          profileSummary: profile.profileSummary,
          preferences: profile.preferencesJson,
          facts: profile.factsJson,
          feedbackPatterns: profile.feedbackPatternsJson,
          lastConversationAt: profile.lastConversationAt,
          lastProfiledAt: profile.lastProfiledAt,
          updatedAt: profile.updatedAt,
        }
      : null,
    periods: periods.map((period) => ({
      id: period.id,
      cadence: period.cadence,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      summary: period.summary,
      conversationCount: period.conversationRefsJson.length,
      refreshedAt: period.refreshedAt,
    })),
    conversationMemory: recentConversationMemory?.summary
      ? {
          summary: recentConversationMemory.summary,
          topics: recentConversationMemory.topicsJson,
          preferences: recentConversationMemory.preferencesJson,
          messageCount: recentConversationMemory.messageCount,
          lastMessageAt: recentConversationMemory.lastMessageAt,
          updatedAt: recentConversationMemory.updatedAt,
        }
      : null,
  };
}

function formatMessagesForMemory(inputMessages: Array<{ content: string }>) {
  return inputMessages
    .map((message, index) => `${index + 1}. User: ${truncate(message.content, 1800)}`)
    .join("\n\n");
}

function isConversationMemoryFresh(
  existing: { lastMessageAt: Date | null; updatedAt: Date },
  conversationUpdatedAt: Date
) {
  const trackedAt = existing.lastMessageAt ?? existing.updatedAt;
  return trackedAt.getTime() >= conversationUpdatedAt.getTime();
}

// ponytail: db/model are parameters only so the test can pass fakes.
export async function refreshRecentConversationMemory({
  clerkUserId,
  force,
  conversationLimit,
  db = getDb(),
  model = gateway(MEMORY_MODEL),
}: {
  clerkUserId: string;
  force: boolean;
  conversationLimit: number;
  db?: Db;
  model?: Model;
}): Promise<{ status: ConversationRefreshStatus; conversationsScanned: number }> {
  const existing = await db.query.conversationMemories.findFirst({
    where: eq(conversationMemories.clerkUserId, clerkUserId),
  });
  const input = await loadConversationMemoryInput({
    clerkUserId,
    limit: conversationLimit,
    db,
  });

  if (!input.latestConversationAt || input.sections.length === 0) {
    return { status: "empty", conversationsScanned: input.conversations.length };
  }

  // An empty summary is only the cron's mark that it tried: nothing is saved yet.
  if (existing?.summary && !force && isConversationMemoryFresh(existing, input.latestConversationAt)) {
    return { status: "skipped", conversationsScanned: input.conversations.length };
  }

  const prompt = [
    "Update one compact recent-conversations memory for a personal LDS RAG assistant.",
    "Capture only personalization signals: user interests, recurring goals, explicit preferences, durable corrections, and stable user facts intentionally shared.",
    "Preserve useful existing memory, add new useful signals, and remove stale details if contradicted.",
    "Do not store source text, citations, doctrinal claims, private speculation, or sensitive inferences. Keep this as one ongoing summary, not one note per conversation.",
    "Existing recent-conversations memory:",
    existing?.summary || "(none)",
    "Recent conversations (the user's questions only; newest first, both chats and the questions in each):",
    input.sections.join("\n\n---\n\n"),
  ].join("\n\n");

  let object: z.infer<typeof conversationMemorySchema>;
  try {
    const result = await generateObject({
      model,
      schema: conversationMemorySchema,
      maxOutputTokens: MEMORY_MAX_OUTPUT_TOKENS,
      instructions: "You write concise durable memory for personalization. Reply with one JSON object with exactly these keys: summary (string, at most 1500 characters), topics (at most 12 strings of at most 80 characters), preferences, facts, feedbackPatterns (each at most 12 strings of at most 160 characters).",
      prompt: truncate(prompt, MAX_SUMMARY_INPUT_CHARS),
    });
    object = result.object;
  } catch (error) {
    console.error("Failed to refresh conversation memory", {
      clerkUserId,
      error: errorSummary(error),
    });
    return { status: "failed", conversationsScanned: input.conversations.length };
  }

  const summary = truncate(object.summary.replace(/\s+/g, " "), 1500);
  const topics = compactItems(object.topics, 12, 80);
  const preferences = compactItems(object.preferences, 12);
  const facts = compactItems(object.facts, 12);
  const feedbackPatterns = compactItems(object.feedbackPatterns, 12);
  const profile = await loadProfile(clerkUserId, db);
  const now = new Date();

  await db
    .insert(conversationMemories)
    .values({
      clerkUserId,
      summary,
      topicsJson: topics,
      preferencesJson: preferences,
      messageCount: input.messagesIncluded,
      lastMessageAt: input.latestConversationAt,
      summarizedAt: now,
    })
    .onConflictDoUpdate({
      target: conversationMemories.clerkUserId,
      set: {
        summary,
        topicsJson: topics,
        preferencesJson: preferences,
        messageCount: input.messagesIncluded,
        lastMessageAt: input.latestConversationAt,
        summarizedAt: now,
        updatedAt: now,
      },
    })
    .catch((error) => {
      throw safeError("memory write", error);
    });

  await db
    .insert(userMemoryProfiles)
    .values({
      clerkUserId,
      profileSummary: mergeSummary(profile?.profileSummary, summary, 1400),
      preferencesJson: compactItems([
        ...preferences,
        ...(profile?.preferencesJson ?? []),
      ], 24),
      factsJson: compactItems([...facts, ...(profile?.factsJson ?? [])], 24),
      feedbackPatternsJson: compactItems([
        ...feedbackPatterns,
        ...(profile?.feedbackPatternsJson ?? []),
      ], 20),
      lastConversationAt: input.latestConversationAt,
      lastProfiledAt: now,
    })
    .onConflictDoUpdate({
      target: userMemoryProfiles.clerkUserId,
      set: {
        profileSummary: mergeSummary(profile?.profileSummary, summary, 1400),
        preferencesJson: compactItems([
          ...preferences,
          ...(profile?.preferencesJson ?? []),
        ], 24),
        factsJson: compactItems([...facts, ...(profile?.factsJson ?? [])], 24),
        feedbackPatternsJson: compactItems([
          ...feedbackPatterns,
          ...(profile?.feedbackPatternsJson ?? []),
        ], 20),
        lastConversationAt: input.latestConversationAt,
        lastProfiledAt: now,
        updatedAt: now,
      },
    })
    .catch((error) => {
      throw safeError("memory write", error);
    });

  return { status: "updated", conversationsScanned: input.conversations.length };
}

export async function refreshUserMemory(
  clerkUserId: string,
  options: { force?: boolean; forcePeriods?: boolean; conversationLimit?: number } = {}
) {
  // Guests get no long-term memory; their chats are claimed on sign-up.
  if (!MEMORY_ENABLED || isGuestId(clerkUserId)) {
    return {
      enabled: false,
      conversationsScanned: 0,
      conversationsUpdated: 0,
      conversationsSkipped: 0,
      conversationsFailed: 0,
      periodsUpdated: 0,
    };
  }

  const now = new Date();
  const force = options.force ?? true;
  const forcePeriods = options.forcePeriods ?? force;
  const conversationLimit = options.conversationLimit ?? MANUAL_REFRESH_CONVERSATION_LIMIT;
  const conversationMemoryResult = await refreshRecentConversationMemory({
    clerkUserId,
    force,
    conversationLimit,
  });

  const periodResults = await Promise.all([
    refreshPeriodSummary(clerkUserId, "weekly", now, { force: forcePeriods }),
    refreshPeriodSummary(clerkUserId, "monthly", now, { force: forcePeriods }),
  ]);

  return {
    enabled: true,
    conversationsScanned: conversationMemoryResult.conversationsScanned,
    conversationsUpdated: conversationMemoryResult.status === "updated" ? 1 : 0,
    conversationsSkipped: conversationMemoryResult.status === "skipped" ? 1 : 0,
    conversationsFailed: conversationMemoryResult.status === "failed" ? 1 : 0,
    periodsUpdated: periodResults.filter(Boolean).length,
  };
}

export async function refreshActiveUsersMemory(
  // ponytail: only so the test can pass a fake database, user refresh and clock.
  { db: fakeDb, refresh = refreshUserMemory, clock = Date.now }: {
    db?: Db;
    refresh?: typeof refreshUserMemory;
    clock?: () => number;
  } = {}
) {
  if (!MEMORY_ENABLED) {
    return {
      enabled: false,
      usersPending: 0,
      usersScanned: 0,
      usersFailed: 0,
      usersUpdated: 0,
      conversationsScanned: 0,
      conversationsUpdated: 0,
      conversationsSkipped: 0,
      conversationsFailed: 0,
      periodsUpdated: 0,
      results: [],
    };
  }

  const startedAt = clock();
  const db = fakeDb ?? getDb();
  // Due: not looked at for a week (or never), and a message of theirs is newer than what the
  // memory covers. The longest waiting first.
  const pending = await db
    .select({
      clerkUserId: conversations.clerkUserId,
      summarizedAt: conversationMemories.summarizedAt,
      updatedAt: conversationMemories.updatedAt,
    })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .leftJoin(conversationMemories, eq(conversationMemories.clerkUserId, conversations.clerkUserId))
    .where(and(
      eq(messages.role, "user"),
      notLike(conversations.clerkUserId, "guest:%"),
      or(
        isNull(conversationMemories.clerkUserId),
        lt(conversationMemories.summarizedAt, new Date(startedAt - CRON_REFRESH_AFTER_MS))
      )
    ))
    .groupBy(
      conversations.clerkUserId,
      conversationMemories.summarizedAt,
      conversationMemories.updatedAt,
      conversationMemories.lastMessageAt
    )
    .having(sql`${conversationMemories.lastMessageAt} is null or max(${messages.createdAt}) > ${conversationMemories.lastMessageAt}`)
    .orderBy(sql`${conversationMemories.summarizedAt} asc nulls first`);

  const results = [];
  let usersScanned = 0;
  let usersFailed = 0;
  for (const { clerkUserId: userId, summarizedAt, updatedAt } of pending) {
    if (clock() - startedAt >= CRON_START_BUDGET_MS) break;
    usersScanned += 1;
    try {
      // Marked before the work, dated 6 days back: a user who fails or outlasts the function
      // is due again the next day. A success overwrites it with now. The mark leaves updatedAt
      // (what the user sees) alone, while a success writes both together: apart, the last try
      // failed too, and this one is dated now, to wait a week.
      const failedBefore = Boolean(
        summarizedAt && updatedAt && Math.abs(summarizedAt.getTime() - updatedAt.getTime()) > 3600_000
      );
      const mark = new Date(clock() - (failedBefore ? 0 : 6 * 24 * 3600_000));
      await db
        .insert(conversationMemories)
        .values({ clerkUserId: userId, summarizedAt: mark })
        .onConflictDoUpdate({
          target: conversationMemories.clerkUserId,
          set: {
            summarizedAt: mark,
            updatedAt: sql`${conversationMemories.updatedAt}`,
          },
        });
      const result = await refresh(userId, {
        force: false,
        forcePeriods: false,
        conversationLimit: CRON_REFRESH_CONVERSATION_LIMIT,
      });
      results.push({ userId, ...result });
      // A model error is returned, not thrown.
      if (result.conversationsFailed > 0) usersFailed += 1;
    } catch (error) {
      usersFailed += 1;
      console.error("Failed to refresh user memory", {
        clerkUserId: userId,
        error: errorSummary(error),
      });
    }
  }

  return {
    enabled: true,
    usersPending: pending.length,
    usersScanned,
    usersFailed,
    usersUpdated: results.filter(
      (result) => result.conversationsUpdated > 0 || result.periodsUpdated > 0
    ).length,
    conversationsScanned: results.reduce(
      (total, result) => total + result.conversationsScanned,
      0
    ),
    conversationsUpdated: results.reduce(
      (total, result) => total + result.conversationsUpdated,
      0
    ),
    conversationsSkipped: results.reduce(
      (total, result) => total + result.conversationsSkipped,
      0
    ),
    conversationsFailed: results.reduce(
      (total, result) => total + result.conversationsFailed,
      0
    ),
    periodsUpdated: results.reduce((total, result) => total + result.periodsUpdated, 0),
    results,
  };
}

export async function recordPersonalMemory({
  clerkUserId,
  summary,
  preferences = [],
  facts = [],
  feedbackPatterns = [],
  occurredAt = new Date(),
}: RecordPersonalMemoryInput): Promise<void> {
  if (!MEMORY_ENABLED) return;

  try {
    const db = getDb();
    const profile = await loadProfile(clerkUserId);
    const profileSummary = mergeSummary(profile?.profileSummary, summary, 1400);

    await db
      .insert(userMemoryProfiles)
      .values({
        clerkUserId,
        profileSummary,
        preferencesJson: compactItems([
          ...preferences,
          ...(profile?.preferencesJson ?? []),
        ], 24),
        factsJson: compactItems([...facts, ...(profile?.factsJson ?? [])], 24),
        feedbackPatternsJson: compactItems([
          ...feedbackPatterns,
          ...(profile?.feedbackPatternsJson ?? []),
        ], 20),
        lastConversationAt: occurredAt,
        lastProfiledAt: occurredAt,
      })
      .onConflictDoUpdate({
        target: userMemoryProfiles.clerkUserId,
        set: {
          profileSummary,
          preferencesJson: compactItems([
            ...preferences,
            ...(profile?.preferencesJson ?? []),
          ], 24),
          factsJson: compactItems([...facts, ...(profile?.factsJson ?? [])], 24),
          feedbackPatternsJson: compactItems([
            ...feedbackPatterns,
            ...(profile?.feedbackPatternsJson ?? []),
          ], 20),
          lastConversationAt: occurredAt,
          lastProfiledAt: occurredAt,
          updatedAt: occurredAt,
        },
      });

  } catch (error) {
    console.error("Failed to update user memory profile", errorSummary(error));
  }
}


export function createMemoryTools({
  clerkUserId,
}: {
  clerkUserId: string;
}) {
  return {
    read_personal_memory: tool({
      description:
        "Read the user's full saved personalization memory when the current turn needs more detail than the brief memory hints. Use only for personalization, continuity, explicit preference questions, or when the user asks what you remember. Do not use memory as doctrinal evidence.",
      inputSchema: z.object({
        reason: z
          .string()
          .min(1)
          .max(240)
          .describe("Why the full saved memory is needed for this turn."),
      }),
      execute: async ({ reason }) => {
        const memory = await getUserMemoryContext(clerkUserId);

        return {
          ok: true,
          reason,
          memory: memory || "No saved personalization memory is available.",
          note: "Use memory subtly for personalization only. Continue grounding factual LDS claims in retrieved sources.",
        };
      },
    }),
    update_personal_memory: tool({
      description:
        "Store durable personalization memory when the user explicitly asks you to remember something, states a stable preference, gives a durable correction, or shares recurring goals. Do not use for ordinary topical questions, retrieved source content, doctrine claims, or sensitive speculation.",
      inputSchema: z.object({
        summary: z
          .string()
          .min(1)
          .max(700)
          .describe("A concise durable memory note, written as a neutral third-person summary."),
        preferences: z
          .array(z.string().trim().min(1).max(160))
          .max(8)
          .default([])
          .describe("Explicit user preferences for tone, depth, language, sources, or workflow."),
        facts: z
          .array(z.string().trim().min(1).max(160))
          .max(8)
          .default([])
          .describe("Stable facts the user intentionally shared about themself. Avoid sensitive inferences."),
        feedbackPatterns: z
          .array(z.string().trim().min(1).max(160))
          .max(8)
          .default([])
          .describe("Durable answer-quality feedback patterns, if explicitly stated."),
      }),
      execute: async ({ summary, preferences, facts, feedbackPatterns }) => {
        await recordPersonalMemory({
          clerkUserId,
          summary,
          preferences,
          facts,
          feedbackPatterns,
        });

        return {
          ok: true,
          stored: true,
          note: "Personalization memory updated. Continue answering normally without exposing the stored memory unless the user asks.",
        };
      },
    }),
  };
}

export async function recordFeedbackMemory(
  { clerkUserId, feedback, comment, question, answerText }: RecordFeedbackMemoryInput,
  // ponytail: only so the test can pass fakes.
  fakes: { db?: Db; model?: Model } = {}
): Promise<void> {
  if (!MEMORY_ENABLED || isGuestId(clerkUserId)) return;
  if (feedback === "up" && !comment?.trim()) return;

  try {
    const db = fakes.db ?? getDb();
    const profile = await loadProfile(clerkUserId, db);
    const now = new Date();

    const prompt = [
      "Update a user memory profile from explicit feedback on an assistant answer.",
      "Capture only durable preferences and feedback patterns. Do not store the full answer or private speculation.",
      "Existing profile summary:",
      profile?.profileSummary || "(none)",
      "Existing preferences:",
      profile?.preferencesJson.join("; ") || "(none)",
      "Existing feedback patterns:",
      profile?.feedbackPatternsJson.join("; ") || "(none)",
      `Feedback: ${feedback}`,
      `Comment: ${comment || "(none)"}`,
      "Question:",
      truncate(question ?? "", 1600) || "(none)",
      "Answer excerpt:",
      truncate(answerText ?? "", 2400) || "(none)",
    ].join("\n\n");

    const { object } = await generateObject({
      model: fakes.model ?? gateway(MEMORY_MODEL),
      schema: feedbackMemorySchema,
      maxOutputTokens: MEMORY_MAX_OUTPUT_TOKENS,
      instructions: "You maintain concise durable feedback memory. Reply with one JSON object with exactly these keys: profileSummary (string, at most 1400 characters), preferences, feedbackPatterns (each at most 12 strings of at most 160 characters).",
      prompt: truncate(prompt, MAX_SUMMARY_INPUT_CHARS),
    });

    const profileSummary = truncate(object.profileSummary.trim(), 1400);
    const preferences = compactItems(object.preferences, 12);
    const feedbackPatterns = compactItems(object.feedbackPatterns, 12);
    // Nothing durable in this feedback is normal: write nothing, log nothing.
    if (!profileSummary && !preferences.length && !feedbackPatterns.length) return;

    await db
      .insert(userMemoryProfiles)
      .values({
        clerkUserId,
        profileSummary,
        preferencesJson: compactItems([
          ...preferences,
          ...(profile?.preferencesJson ?? []),
        ], 24),
        feedbackPatternsJson: compactItems([
          ...feedbackPatterns,
          ...(profile?.feedbackPatternsJson ?? []),
        ], 20),
        factsJson: profile?.factsJson ?? [],
        lastProfiledAt: now,
      })
      .onConflictDoUpdate({
        target: userMemoryProfiles.clerkUserId,
        set: {
          profileSummary: profileSummary || profile?.profileSummary || "",
          preferencesJson: compactItems([
            ...preferences,
            ...(profile?.preferencesJson ?? []),
          ], 24),
          feedbackPatternsJson: compactItems([
            ...feedbackPatterns,
            ...(profile?.feedbackPatternsJson ?? []),
          ], 20),
          factsJson: profile?.factsJson ?? [],
          lastProfiledAt: now,
          updatedAt: now,
        },
      });
  } catch (error) {
    console.error("Failed to update feedback memory", errorSummary(error));
  }
}
