/**
 * POST /api/chat when the model returns a tool call although tool choice is none
 * (last step, or fixed chunks): the text already written is saved and the client
 * gets no error. And a regenerate of an answer that changed meanwhile. The real route runs; auth, the database and the model's HTTP
 * reply are stubbed.
 *
 * Run: `pnpm run test:chat-tool-choice`
 */
export {}; // a module, not a global script

type Write = { op: string; values: Record<string, unknown> };
let writes: Write[] = [];
let turnId = "";
let failed = false;
/** The stored chat of a regenerate, and how many requests were counted against the limit. */
let stored: { id: number; role: string; content: string; streamId?: string; versionsJson?: { text: string; sources: [] }[] }[] = [];
let regenerated: string | number = "";
let counted = 0;

// Every query builder call returns itself; awaiting it gives `rows`.
const query = (op: string, rows: unknown[] = []): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => {
      if (key === "then") return (resolve: (rows: unknown[]) => void) => resolve(rows);
      return (values: Record<string, unknown>) => {
        if (key === "values" || key === "set") {
          writes.push({ op, values });
          if (values.generationStatus === "streaming") {
            turnId = String(values.activeTurnId);
            failed = false;
          }
          if (values.generationStatus === "error") failed = true;
        }
        if (key === "returning") return Promise.resolve([{ id: "c1", title: null }]);
        return query(op, rows);
      };
    },
  });

const CHAT = "11111111-1111-4111-8111-111111111111";
const db = {
  query: {
    userSettings: { findFirst: async () => undefined },
    conversations: {
      findFirst: async () => ({ id: CHAT, generationStatus: failed ? "error" : "streaming", activeTurnId: turnId }),
    },
  },
  insert: () => query("insert"),
  update: () => query("update"),
  select: (columns: object = {}) => {
    const target = stored.find((m) => m.role === "assistant" && (String(m.id) === String(regenerated) || m.streamId === regenerated));
    if ("answerId" in columns) return query("select", [{ answerId: target?.id ?? null, versions: target?.versionsJson?.length ?? null }]);
    return query("select", "versionsJson" in columns ? stored : []);
  },
  batch: async (queries: unknown[]) => queries.map(() => []),
};

function stub(id: string, exports: object) {
  const path = require.resolve(id);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("next/server", { after: () => {} });
// Off whatever the environment holds: the Vercel build has the Redis variables.
stub("@/lib/chat/rate-limit", {
  getChatRateLimiter: () => async () => {
    counted += 1;
    return { success: true, limit: 9, remaining: 8, reset: 0, giveBack: async () => {} };
  },
});
stub("@/lib/chat/resumable-stream", { getChatStreamContext: () => null });
delete process.env.RAG_VERSE_TABLE;
stub("@/lib/db", { getDb: () => db });
stub("@/lib/auth/guest", { getViewer: async () => ({ userId: "guest:test" }), isGuestId: () => true });

process.env.AI_GATEWAY_API_KEY = "test";

let parts: object[] = [];
let requests: { toolChoice?: { type: string }; tools?: unknown[] }[] = [];
globalThis.fetch = async (_url, init) => {
  requests.push(JSON.parse(String(init?.body)));
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
  const stream = [{ type: "stream-start", warnings: [] }, ...parts, { type: "finish", finishReason: { unified: "tool-calls" }, usage }];
  return new Response(stream.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
};

const toolCall = { type: "tool-call", toolCallId: "t1", toolName: "semantic_search", input: '{"query":"faith"}' };
const textParts = [
  { type: "text-start", id: "0" },
  { type: "text-delta", id: "0", delta: "Faith is trust in Christ." },
  { type: "text-end", id: "0" },
];

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

async function turn(modelParts: object[], extra: object = {}) {
  const { POST } = await import("@/app/api/chat/route");
  writes = [];
  requests = [];
  counted = 0;
  parts = modelParts;
  const res = await POST(
    new Request("http://test/api/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "What is faith?" }] }],
        // Fixed chunks: tool choice is none from the first step.
        fixedChunks: [{ id: "1", text: "Faith.", source: "scriptures", score: 1, language: "eng" }],
        ...extra,
      }),
    })
  );
  const body = await res.text();
  // The save runs as the stream ends.
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { status: res.status, body, saved: writes.find((w) => w.values.role === "assistant")?.values.content };
}

async function main() {
  const answered = await turn([...textParts, toolCall]);
  check("tool choice is none and the tools are still sent", requests[0]?.toolChoice?.type === "none" && !!requests[0].tools?.length);
  check("one model call", requests.length === 1);
  check("the text already written is saved", answered.saved === "Faith is trust in Christ.");
  check("the turn is not marked as failed", !failed);
  check("the client gets the text and no error", answered.body.includes("Christ") && !answered.body.includes('"type":"error"'));

  const empty = await turn([toolCall]);
  check("with no text the turn still fails", failed && empty.saved === undefined);
  check("with no text the client still gets the error", empty.body.includes('"type":"error"'));

  stored = [
    { id: 1, role: "user", content: "q1" },
    { id: 2, role: "assistant", content: "a1", streamId: "s2" },
    { id: 3, role: "user", content: "q2" },
    { id: 4, role: "assistant", content: "a2", versionsJson: [{ text: "a", sources: [] }, { text: "a2", sources: [] }] },
  ];
  const regenerate = (id: string | number, versionCount?: number) => {
    regenerated = id;
    failed = true; // no turn is running
    return turn(textParts, { trigger: "regenerate-message", conversationId: CHAT, messageId: id, versionCount });
  };
  for (const id of ["old-stream", 3, 99]) {
    const { status, body } = await regenerate(id);
    check(`regenerating ${id}, not an answer (any more): 409 with its own code`, status === 409 && body === '{"error":"answer_changed"}');
    check("before the limit, the model and any write", counted === 0 && requests.length === 0 && writes.length === 0);
  }
  // 2: the released apps' numeric id.
  for (const id of [2, "2", "s2"]) {
    const { status } = await regenerate(id);
    const versions = writes.find((w) => w.values.versionsJson)?.values.versionsJson as { text: string }[] | undefined;
    check(
      `regenerating ${JSON.stringify(id)}: that answer, not the last one`,
      status === 200 && counted === 1 && versions?.map((v) => v.text).join() === "a1,Faith is trust in Christ."
    );
  }
  // The stored id stays the same when another tab regenerates: the website sends how many versions it knows.
  const behind = await regenerate(4, 1);
  check("a version this page never saw: 409, not counted", behind.status === 409 && behind.body.includes("answer_changed") && counted === 0);
  for (const [id, count] of [[4, 2], [2, 1]]) {
    check(`the versions it knows (${count}): regenerated`, (await regenerate(id, count)).status === 200);
  }
  process.exit(failures ? 1 : 0);
}

main();
