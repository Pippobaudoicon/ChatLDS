/**
 * Votes on a just-streamed answer: the client sends the stream's message id, and the vote
 * must end up on the stored message. The database is a stubbed fetch.
 *
 * Run: `pnpm run test:feedback`
 */
import { attachEarlyVotes, saveFeedback, votesOn } from "@/lib/chat/feedback";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

process.env.DATABASE_URL = "postgresql://u:p@db.test/db";

type Statement = { query: string; params: unknown[] };
let statements: Statement[] = [];
let storedAnswer = false;
let earlierVote = false;
globalThis.fetch = async (_url, init) => {
  const sent = JSON.parse(String(init?.body)) as Statement;
  statements.push(sent);
  const found = (rows: unknown[][]) => Response.json({ command: "SELECT", rowCount: rows.length, rows, fields: (rows[0] ?? []).map(() => ({ name: "x", dataTypeID: 25 })) });
  if (!sent.query.startsWith("select")) return found([]);
  if (sent.query.includes('from "rag_conversations"')) return found([["c"]]);
  if (sent.query.includes('from "rag_message_feedback"')) return found(earlierVote ? [[7]] : []);
  return found(storedAnswer ? [[42]] : []);
};

// A guest: no memory is kept, so nothing calls a model.
const GUEST = "guest:3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f";
const vote = async () => {
  statements = [];
  const response = await saveFeedback(GUEST, {
    conversationId: "11111111-1111-4111-8111-111111111111",
    assistantMessageId: null,
    clientMessageId: "stream-id",
    feedback: "up",
  });
  return {
    ok: response.status === 200,
    answer: statements.find((s) => s.query.includes('from "rag_messages"')),
    earlier: statements.find((s) => s.query.startsWith("select") && s.query.includes('from "rag_message_feedback"')),
    insert: statements.find((s) => s.query.startsWith("insert")),
    update: statements.find((s) => s.query.startsWith("update")),
  };
};

void (async () => {
  storedAnswer = true;
  const first = await vote();
  check(
    "the answer is found by its stream id, in this conversation",
    !!first.answer?.query.includes("->>'streamMessageId' = ") &&
      first.answer.query.includes('"conversation_id" = ') &&
      first.answer.params.includes("stream-id")
  );
  check("the vote points to the stored message", first.ok && !!first.insert?.params.map(String).includes("42"));
  earlierVote = true;
  const again = await vote();
  check("voting again updates the row", again.ok && !!again.update && !again.insert);
  const set = again.update?.query.match(/"sources_json" = \$(\d+)/);
  check("voting again clears an older copy of the sources", !!set && again.update?.params[Number(set[1]) - 1] === null);

  storedAnswer = false;
  earlierVote = false;
  const early = await vote();
  check("a vote before the answer is stored is kept", early.ok && !!early.insert?.params.includes("stream-id"));
  check(
    "the insert looks the answer up again",
    !!early.insert?.query.includes('(select "id" from "rag_messages"') && early.insert.query.includes("limit $")
  );
  earlierVote = true;
  const earlyAgain = await vote();
  check(
    "and voting again before then updates it",
    !!earlyAgain.earlier?.query.includes('"assistant_message_id" is null') && !!earlyAgain.update && !earlyAgain.insert
  );

  const attach = attachEarlyVotes("11111111-1111-4111-8111-111111111111", "stream-id").toSQL();
  check(
    "saving the answer attaches the votes still without one",
    attach.sql.startsWith('update "rag_message_feedback" set "assistant_message_id" = ((select "id" from "rag_messages"') &&
      attach.sql.includes('"assistant_message_id" is null') &&
      attach.params.filter((p) => p === "stream-id").length === 2 &&
      attach.params.includes("assistant") &&
      attach.sql.includes("limit $")
  );
  const regenerated = attachEarlyVotes("11111111-1111-4111-8111-111111111111", "stream-id", 42).toSQL();
  check("a regenerate attaches to the known message", regenerated.params[0] === 42 && !regenerated.sql.includes("select"));

  // Stored votes of two users; the fake database answers by the user the query asks for.
  const rows = [
    { owner: GUEST, row: [1, "up", null] },
    { owner: GUEST, row: [1, "down", "long"] },
    { owner: GUEST, row: [null, "up", null] },
    { owner: "someone-else", row: [1, "up", null] },
    { owner: "someone-else", row: [2, "up", null] },
  ];
  globalThis.fetch = async (_url, init) => {
    const { query, params } = JSON.parse(String(init?.body)) as Statement;
    const asked = query.match(/"clerk_user_id" = \$(\d+)/);
    const found = rows.filter((r) => !asked || r.owner === params[Number(asked[1]) - 1]).map((r) => r.row);
    return Response.json({ command: "SELECT", rowCount: found.length, rows: found, fields: [1, 2, 3].map(() => ({ name: "x", dataTypeID: 25 })) });
  };
  const votes = await votesOn("11111111-1111-4111-8111-111111111111", GUEST);
  check("the latest vote on an answer counts", votes.get(1)?.value === "down" && votes.get(1)?.comment === "long");
  check("another user's votes are not returned", votes.size === 1);

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
})();
