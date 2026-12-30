import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import { drizzle } from "drizzle-orm/pg-proxy";
import * as schema from "../../src/lib/db/schema";
import {
  refreshActiveUsersMemory,
  refreshPeriodSummary,
  refreshRecentConversationMemory,
} from "../../src/lib/memory/conversation-memory";

type Options = NonNullable<Parameters<typeof refreshActiveUsersMemory>[0]>;

// The real query builder over a fake driver: it keeps the SQL and answers the selection.
const run = async (
  users: (string | [string, string, string])[],
  refresh: (userId: string, conversationLimit?: number) => Promise<void | number>,
  seconds = 0
) => {
  const queries: { sql: string; params: unknown[] }[] = [];
  let now = Date.parse("2026-12-30T03:00:00Z");
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });
    // A user alone has no memory yet; else [id, summarizedAt, updatedAt].
    const rows = users.map((user) => (typeof user === "string" ? [user, null, null] : user));
    return { rows: sql.startsWith("select") ? rows : [] };
  }, { schema });
  const result = await refreshActiveUsersMemory({
    db: db as unknown as Options["db"],
    clock: () => now,
    refresh: async (userId, options) => {
      now += seconds * 1000;
      const modelErrors = (await refresh(userId, options?.conversationLimit)) ?? 0;
      return {
        enabled: true, conversationsScanned: 1, conversationsUpdated: 1,
        conversationsSkipped: 0, conversationsFailed: modelErrors, periodsUpdated: 0,
      };
    },
  });
  return { result, queries };
};

void (async () => {
  const logged: unknown[] = [];
  console.error = (...args: unknown[]) => void logged.push(args);

  // Selection: one query over all users with unseen messages, never guests, the longest
  // waiting first, no limit.
  const { queries } = await run([], async () => {});
  assert.equal(queries.length, 1);
  const [{ sql, params }] = queries;
  assert.match(sql, /from "rag_messages" inner join "rag_conversations"/);
  assert.match(sql, /left join "rag_conversation_memories"/);
  assert.match(sql, /"role" = \$1 and "rag_conversations"."clerk_user_id" not like \$2/);
  assert.match(sql, /having .*"last_message_at" is null or max\("rag_messages"."created_at"\) > /);
  assert.match(sql, /order by .*"summarized_at" asc nulls first$/);
  assert.doesNotMatch(sql, / limit /);
  assert.deepEqual(params, ["user", "guest:%", "2026-12-23T15:00:00.000Z"]);

  // Time budget: 40s a user, so the fourth one (at 120s) waits for the next run.
  const seen: string[] = [];
  const slow = await run(["a", "b", "c", "d", "e"], async (id) => void seen.push(id), 40);
  assert.deepEqual(seen, ["a", "b", "c"]);
  assert.equal(slow.result.usersPending, 5);
  assert.equal(slow.result.usersScanned, 3);

  // One user's error is logged without its message, and the next one still runs. Each is
  // marked first, without touching the date the user sees.
  seen.length = 0;
  const failing = await run(["a", "b"], async (id) => {
    if (id === "a") throw new Error("private text");
    seen.push(id);
  });
  assert.deepEqual(seen, ["b"]);
  assert.equal(failing.result.usersFailed, 1);
  assert.equal(failing.result.usersUpdated, 1);
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify(logged), /private text/);
  const marks = failing.queries.filter((query) => query.sql.startsWith("insert"));
  assert.equal(marks.length, 2);
  assert.match(marks[0].sql, /do update set "summarized_at" = \$\d+, "updated_at" = "rag_conversation_memories"."updated_at"$/);

  // A model error comes back as a result, and counts as a failed user too.
  const modelError = await run(["a", "b"], async (id) => (id === "a" ? 1 : 0));
  assert.equal(modelError.result.usersFailed, 1);
  assert.equal(modelError.result.usersScanned, 2);

  // Retry: the mark is 6 days back (due tomorrow), or now when the last try failed too.
  const mark = async (user: string | [string, string, string]) =>
    (await run([user], async () => {})).queries[1].params.filter((param) => param !== user[0] && param !== user);
  const [tomorrow, nextWeek] = ["2026-12-24T03:00:00.000Z", "2026-12-30T03:00:00.000Z"];
  assert.ok((await mark("new")).every((param) => param === tomorrow));
  // Last one succeeded: both dates were written together.
  assert.ok((await mark(["ok", "2026-12-20 03:00:30", "2026-12-20 03:00:31"])).every((p) => p === tomorrow));
  // The mark moved summarizedAt only, with and without a saved memory.
  assert.ok((await mark(["failed", "2026-12-23 03:00:00", "2026-12-20 03:00:00"])).every((p) => p === nextWeek));
  assert.ok((await mark(["failed_new", "2026-12-23 03:00:00", "2026-12-29 03:00:00"])).every((p) => p === nextWeek));

  // Only the user's questions are read, so long answers don't push them out of the capped
  // prompt: the cron reads up to 20 chats, and all 15 questions of 5 chats arrive.
  let limit: number | undefined;
  await run(["a"], async (_id, conversationLimit) => void (limit = conversationLimit));
  assert.equal(limit, 20);
  let prompt = "";
  const reading = drizzle(async (sql, params) => {
    if (sql.startsWith("select") && sql.includes('from "rag_conversations"')) {
      return { rows: [1, 2, 3, 4, 5].map((n) => [`c${n}`, "t", "ita", "2026-12-29 10:00:00"]) };
    }
    if (sql.startsWith("select") && sql.includes('from "rag_messages"')) {
      const all = [1, 2, 3].flatMap((n) => [
        ["user", `domanda ${params[0]}.${n} ${"q".repeat(150)}`],
        ["assistant", "risposta ".repeat(500)],
      ]);
      // The query is newest first; answers are left out only if it asks for the user's.
      return { rows: all.filter(([role]) => !params.includes("user") || role === "user").reverse().map(([, text]) => [text]) };
    }
    return { rows: [] };
  }, { schema });
  await refreshRecentConversationMemory({
    clerkUserId: "user_1", force: true, conversationLimit: 20,
    db: reading as unknown as Options["db"],
    model: new MockLanguageModelV4({
      doGenerate: async (options) => {
        prompt = JSON.stringify(options.prompt);
        throw new Error("no");
      },
    }),
  });
  for (const chat of [1, 2, 3, 4, 5]) {
    for (const n of [1, 2, 3]) assert.ok(prompt.includes(`domanda c${chat}.${n}`), `question c${chat}.${n}`);
  }
  assert.ok(!prompt.includes("risposta"));
  logged.length = 0;

  // Past the cap the oldest questions fall off: of 40 in one chat, the last ones arrive.
  const long = drizzle(async (sql) => {
    if (sql.startsWith("select") && sql.includes('from "rag_conversations"')) {
      return { rows: [["c1", "t", "ita", "2026-12-29 10:00:00"]] };
    }
    if (sql.startsWith("select") && sql.includes('from "rag_messages"')) {
      // Newest first, as the query asks.
      return { rows: Array.from({ length: 40 }, (_, i) => [`domanda ${40 - i}.`.padEnd(300, "q")]) };
    }
    return { rows: [] };
  }, { schema });
  await refreshRecentConversationMemory({
    clerkUserId: "user_1", force: true, conversationLimit: 20,
    db: long as unknown as Options["db"],
    model: new MockLanguageModelV4({
      doGenerate: async (options) => {
        prompt = JSON.stringify(options.prompt);
        throw new Error("no");
      },
    }),
  });
  assert.ok(prompt.includes("newest first"));
  assert.ok(prompt.includes("domanda 40.") && prompt.includes("domanda 30."));
  assert.ok(!prompt.includes("domanda 1.") && !prompt.includes("domanda 10."));
  logged.length = 0;

  // Rollups: a model call only when a chat is newer than the saved one.
  const now = new Date("2026-12-29T03:00:00Z"); // a Tuesday
  let calls = 0;
  const model = new MockLanguageModelV4({ doGenerate: async () => { calls += 1; throw new Error("no"); } });
  const rollup = (chatAt: string) => {
    const chain = (rows: unknown[]) => {
      const c = { from: () => c, where: () => c, orderBy: () => c, limit: async () => rows };
      return c;
    };
    let reads = 0;
    const db = {
      query: { userMemoryPeriods: { findFirst: async () => ({ summary: "s", refreshedAt: new Date("2026-12-27T03:00:00Z") }) } },
      select: () => chain(reads++ === 0
        ? [{ id: "c1", title: "t", language: "ita", updatedAt: new Date(chatAt) }]
        : [{ role: "user", content: "x", createdAt: new Date(chatAt) }]),
    } as unknown as Options["db"];
    return refreshPeriodSummary("user_1", "weekly", now, {}, db, model);
  };
  await rollup("2026-12-26T10:00:00Z");
  assert.equal(calls, 0);
  await rollup("2026-12-27T10:00:00Z"); // last week, not rolled up yet
  assert.ok(calls > 0);

  console.log("memory cron: ok");
})().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
