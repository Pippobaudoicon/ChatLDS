import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import {
  conversationMemorySchema,
  feedbackMemorySchema,
  refreshPeriodSummary,
} from "../../src/lib/memory/conversation-memory";

// One conversation with one message, and no saved rollup.
const at = new Date("2026-12-15T10:00:00Z");
const rows = [
  [{ id: "c1", title: "t", language: "ita", updatedAt: at }],
  [{ role: "user", content: "Preferisco risposte brevi.", createdAt: at }],
];
let writes = 0;
let reads = 0;
const query = (result: unknown) => {
  const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => result };
  return chain;
};
const db = {
  query: { userMemoryPeriods: { findFirst: async () => undefined } },
  select: () => query(rows[reads++ % 2]),
  insert: () => ({ values: () => ({ onConflictDoUpdate: async () => void writes++ }) }),
} as unknown as NonNullable<Parameters<typeof refreshPeriodSummary>[4]>;

const answering = (object: unknown) =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(object) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  });

const run = (object: unknown) =>
  refreshPeriodSummary("user_1", "weekly", at, { force: true }, db, answering(object));

void (async () => {
  const logged: unknown[] = [];
  console.error = (...args: unknown[]) => void logged.push(args[0]);

  // Empty summary, or the model's own keys: a logged failure, nothing written.
  for (const bad of [{ summary: "" }, { summary: "  " }, {}, { recent_conversations: "x" }]) {
    assert.equal(await run(bad), false);
  }
  assert.equal(writes, 0);
  assert.equal(logged.length, 4);

  assert.equal(await run({ summary: "Vuole risposte brevi." }), true);
  assert.equal(writes, 1);

  const empty = { summary: "", topics: [], preferences: [], facts: [], feedbackPatterns: [] };
  assert.equal(conversationMemorySchema.safeParse(empty).success, false);
  assert.equal(conversationMemorySchema.safeParse({ summary: "x" }).success, false);
  assert.equal(conversationMemorySchema.safeParse({ ...empty, summary: "x" }).success, true);

  const nothing = { profileSummary: "", preferences: [], feedbackPatterns: [] };
  assert.equal(feedbackMemorySchema.safeParse(nothing).success, false);
  assert.equal(feedbackMemorySchema.safeParse({}).success, false);
  assert.equal(feedbackMemorySchema.safeParse({ ...nothing, preferences: ["brevi"] }).success, true);
  console.log("memory: ok");
})().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
