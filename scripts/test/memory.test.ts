import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import {
  recordFeedbackMemory,
  refreshPeriodSummary,
  refreshRecentConversationMemory,
} from "../../src/lib/memory/conversation-memory";

// One conversation with one message, and nothing saved yet.
const at = new Date("2026-12-15T10:00:00Z");
const rows = [
  [{ id: "c1", title: "t", language: "ita", updatedAt: at }],
  [{ role: "user", content: "Preferisco risposte brevi.", createdAt: at }],
];
let saved: Record<string, unknown>[] = [];
let reads = 0;
const query = (result: unknown) => {
  const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => result };
  return chain;
};
const none = { findFirst: async () => undefined };
const db = {
  query: { userMemoryPeriods: none, conversationMemories: none, userMemoryProfiles: none },
  select: () => query(rows[reads++ % 2]),
  insert: () => ({
    values: (values: Record<string, unknown>) => ({ onConflictDoUpdate: async () => void saved.push(values) }),
  }),
} as unknown as NonNullable<Parameters<typeof refreshPeriodSummary>[4]>;

const outputCaps: unknown[] = [];
const answering = (object: unknown) =>
  new MockLanguageModelV4({
    doGenerate: async ({ maxOutputTokens }) => (outputCaps.push(maxOutputTokens), {
      content: [{ type: "text", text: JSON.stringify(object) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  });

const weekly = (object: unknown) =>
  refreshPeriodSummary("user_1", "weekly", at, { force: true }, db, answering(object));
const conversation = (object: unknown) =>
  refreshRecentConversationMemory({
    clerkUserId: "user_1", force: true, conversationLimit: 1, db, model: answering(object),
  });
const feedback = (object: unknown) =>
  recordFeedbackMemory(
    { clerkUserId: "user_1", feedback: "down", comment: "c", question: "q", answerText: "a" },
    { db, model: answering(object) }
  );

// 13 items, the first far too long.
const many = ["y".repeat(500), ...Array.from({ length: 12 }, (_, i) => `item ${i}`)];
const lengths = (items: unknown) => (items as string[]).map((item) => item.length);

void (async () => {
  const logged: unknown[] = [];
  console.error = (...args: unknown[]) => void logged.push(args[0]);

  // Empty summary, or the model's own keys: a logged failure, nothing written.
  for (const bad of [{ summary: "" }, { summary: "  " }, {}, { recent_conversations: "x" }]) {
    assert.equal(await weekly(bad), false);
  }
  assert.equal((await conversation({ summary: "x" })).status, "failed");
  await feedback({ recent_feedback: "x" });
  assert.equal(saved.length, 0);
  assert.equal(logged.length, 6);

  // Feedback with nothing durable is normal: nothing written, nothing logged.
  await feedback({ profileSummary: " ", preferences: [], feedbackPatterns: [] });
  assert.equal(saved.length, 0);
  assert.equal(logged.length, 6);

  // Too long or too many: saved clamped, the rest kept.
  assert.equal(await weekly({ summary: "x".repeat(5000) }), true);
  assert.equal((saved[0].summary as string).length, 1800);

  saved = [];
  const all = { topics: many, preferences: many, facts: many, feedbackPatterns: many };
  assert.equal((await conversation({ summary: "x".repeat(5000), ...all })).status, "updated");
  const [memory, profile] = saved;
  assert.equal((memory.summary as string).length, 1500);
  assert.deepEqual(lengths(memory.topicsJson).slice(0, 2), [80, 6]);
  assert.equal(lengths(memory.topicsJson).length, 12);
  assert.deepEqual(lengths(memory.preferencesJson).slice(0, 2), [160, 6]);
  assert.equal(lengths(profile.factsJson).length, 12);
  assert.equal((profile.profileSummary as string).length, 1400);

  saved = [];
  await feedback({ profileSummary: "x".repeat(5000), preferences: many, feedbackPatterns: many });
  assert.equal((saved[0].profileSummary as string).length, 1400);
  assert.equal(lengths(saved[0].preferencesJson).length, 12);
  assert.equal(lengths(saved[0].feedbackPatternsJson)[0], 160);
  assert.equal(logged.length, 6);
  assert.ok(outputCaps.every((cap) => cap === 8000), "every memory call caps its output");
  console.log("memory: ok");
})().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
