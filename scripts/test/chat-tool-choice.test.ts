/**
 * POST /api/chat when the model returns a tool call although tool choice is none
 * (last step, or fixed chunks): the text already written is saved and the client
 * gets no error. The real route runs; auth, the database and the model's HTTP
 * reply are stubbed.
 *
 * Run: `pnpm run test:chat-tool-choice`
 */
export {}; // a module, not a global script

type Write = { op: string; values: Record<string, unknown> };
let writes: Write[] = [];
let turnId = "";
let failed = false;

// Every query builder call returns itself; awaiting it gives no rows.
const query = (op: string): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => {
      if (key === "then") return (resolve: (rows: unknown[]) => void) => resolve([]);
      return (values: Record<string, unknown>) => {
        if (key === "values" || key === "set") {
          writes.push({ op, values });
          if (values.generationStatus === "streaming") turnId = String(values.activeTurnId);
          if (values.generationStatus === "error") failed = true;
        }
        if (key === "returning") return Promise.resolve([{ id: "c1", title: null }]);
        return query(op);
      };
    },
  });

const db = {
  query: {
    userSettings: { findFirst: async () => undefined },
    conversations: {
      findFirst: async () => ({ generationStatus: failed ? "error" : "streaming", activeTurnId: turnId }),
    },
  },
  insert: () => query("insert"),
  update: () => query("update"),
  select: () => query("select"),
  batch: async (queries: unknown[]) => queries.map(() => []),
};

function stub(id: string, exports: object) {
  const path = require.resolve(id);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("next/server", { after: () => {} });
// Off whatever the environment holds: the Vercel build has the Redis variables.
stub("@/lib/chat/rate-limit", { getChatRateLimiter: () => null });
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

async function turn(modelParts: object[]) {
  const { POST } = await import("@/app/api/chat/route");
  writes = [];
  requests = [];
  failed = false;
  parts = modelParts;
  const res = await POST(
    new Request("http://test/api/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "What is faith?" }] }],
        // Fixed chunks: tool choice is none from the first step.
        fixedChunks: [{ id: "1", text: "Faith.", source: "scriptures", score: 1, language: "eng" }],
      }),
    })
  );
  const body = await res.text();
  // The save runs as the stream ends.
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { body, saved: writes.find((w) => w.values.role === "assistant")?.values.content };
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
  process.exit(failures ? 1 : 0);
}

main();
