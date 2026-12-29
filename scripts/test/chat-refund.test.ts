/**
 * What one POST /api/chat costs: nothing when no answer reaches the user, one message when it
 * does. The real route and limiter run; auth, the database, Redis and the model's HTTP reply
 * are stubbed.
 *
 * Run: `pnpm run test:chat-refund`
 */
export {}; // a module, not a global script

const DAY = 86_400_000;
const BLOCK = 30 * DAY;
const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;

// Upstash REST: the sliding-window script and INCRBY. Nothing expires here.
const redis = new Map<string, number>();
let refundsFail = false;
function command([op, ...args]: (string | number)[]) {
  op = String(op).toLowerCase();
  if (op === "evalsha" || op === "eval") {
    const [current, previous] = args.slice(2) as string[];
    const [limit, now, window, by] = args.slice(2 + Number(args[1])).map(Number);
    const used = (redis.get(current) ?? 0) + Math.floor((1 - (now % window) / window) * (redis.get(previous) ?? 0));
    if (used >= limit) return { result: [-1, limit] };
    redis.set(current, (redis.get(current) ?? 0) + by);
    return { result: [limit - used - by, limit] };
  }
  if (op === "incrby") {
    if (refundsFail) return { error: "ERR down" };
    const key = String(args[0]);
    redis.set(key, (redis.get(key) ?? 0) + Number(args[1]));
    return { result: redis.get(key) };
  }
  return { result: null };
}

type Model = { status?: number; parts?: object[]; before?: () => void; broken?: boolean };
let model: Model = {};
globalThis.fetch = (async (url: unknown, init: RequestInit) => {
  const body = JSON.parse(String(init.body));
  if (String(url).startsWith("https://redis.test")) {
    return Response.json(Array.isArray(body[0]) ? body.map(command) : command(body));
  }
  model.before?.();
  if (model.status) return new Response("{}", { status: model.status });
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
  const stream = [{ type: "stream-start", warnings: [] }, ...(model.parts ?? []), { type: "finish", finishReason: { unified: "stop" }, usage }];
  const events = stream.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");
  // `broken`: the connection drops before the model has sent anything.
  const reply = model.broken ? new ReadableStream({ start: (c) => c.error(new Error("reset")) }) : events;
  return new Response(reply, {
    headers: { "content-type": "text/event-stream" },
  });
}) as typeof fetch;
process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "test";
process.env.AI_GATEWAY_API_KEY = "test";
delete process.env.RAG_VERSE_TABLE;

const CHAT = "11111111-1111-4111-8111-111111111111";
let user = "";
let chat: "missing" | "idle" | "running" = "idle";
let claimLost = false;
let dbDown = false;
let turnId = "";
let failed = false;
let body = "";

// Every query builder call returns itself; awaiting it gives no rows.
const query = (): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => {
      if (key === "then") return (resolve: (rows: unknown[]) => void) => resolve([]);
      return (values: Record<string, unknown>) => {
        if (key === "set" && values.generationStatus === "streaming") {
          turnId = String(values.activeTurnId);
          failed = false;
        }
        if (key === "set" && values.generationStatus === "error") failed = true;
        if (key === "returning") return Promise.resolve(claimLost ? [] : [{ id: CHAT, title: null }]);
        return query();
      };
    },
  });
// Any table not named here (the signed-in user's memory) has no rows.
const emptyTable = { findFirst: async () => undefined, findMany: async () => [] };
const tables: Record<string, object> = {
  conversations: {
      findFirst: async (options: { columns?: object }) => {
        if (options.columns) return { generationStatus: failed ? "error" : "streaming", activeTurnId: turnId };
        if (chat === "missing") return undefined;
        return chat === "idle"
          ? { id: CHAT, title: "t", generationStatus: "complete" }
          : { id: CHAT, title: "t", generationStatus: "streaming", generationStartedAt: new Date(Date.now()), activeTurnId: "other" };
      },
    },
};
const db = {
  query: new Proxy(tables, { get: (known, name) => known[String(name)] ?? emptyTable }),
  insert: () => {
    if (dbDown) throw new Error("db down");
    return query();
  },
  update: query,
  select: query,
  batch: async (queries: unknown[]) => queries.map(() => []),
};

function stub(id: string, exports: object) {
  const path = require.resolve(id);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("next/server", { after: () => {} });
stub("@/lib/chat/resumable-stream", { getChatStreamContext: () => null });
stub("@/lib/db", { getDb: () => db });
stub("@/lib/auth/guest", { getViewer: async () => ({ userId: user }), isGuestId: (id: string) => id.startsWith("guest:") });
const logged: string[] = [];
console.error = (...args: unknown[]) => void logged.push(String(args[0]));

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

const IP = "203.0.113.7";
const text = [
  { type: "text-start", id: "0" },
  { type: "text-delta", id: "0", delta: "Faith is trust in Christ." },
  { type: "text-end", id: "0" },
];

async function post(extra: object = {}, question = "What is faith?", stop = false) {
  const { POST } = await import("@/app/api/chat/route");
  const { CLIENT_IP_HEADER } = await import("@/lib/auth/client-ip");
  let status: number | "threw";
  try {
    const res = await POST(
      new Request("http://test/api/chat", {
        method: "POST",
        headers: { [CLIENT_IP_HEADER]: IP },
        body: JSON.stringify({
          messages: [{ role: "user", parts: [{ type: "text", text: question }] }],
          fixedChunks: [{ id: "1", text: "Faith.", source: "scriptures", score: 1, language: "eng" }],
          ...extra,
        }),
      })
    );
    status = res.status;
    // The user's stop button: the client stops reading, the server goes on.
    if (stop) await res.body?.cancel();
    else body = await res.text();
  } catch {
    status = "threw";
  }
  // The save runs as the stream ends.
  await new Promise((resolve) => setTimeout(resolve, 100));
  return status;
}

/** Messages in the counters whose key contains `part`, over all 30-day blocks. */
const count = (part: string) => [...redis].filter(([key]) => key.includes(part)).reduce((sum, [, n]) => sum + n, 0);

async function main() {
  const inChat = { conversationId: CHAT };
  const noAnswer: [string, number | "threw", () => void, object, string?][] = [
    ["chat not found", 404, () => (chat = "missing"), inChat],
    ["a response already running", 409, () => (chat = "running"), inChat],
    ["the claim lost to another request", 409, () => (claimLost = true), inChat],
    ["saved question not found", 400, () => {}, { ...inChat, persistedUserMessageId: 77 }],
    ["empty question", 400, () => {}, {}, " "],
    ["database error", "threw", () => (dbDown = true), inChat],
    ["model error", 200, () => (model = { status: 400 }), inChat],
    ["model connection drops", 200, () => (model = { broken: true }), inChat],
    ["empty answer", 200, () => (model = { parts: [] }), inChat],
  ];

  let n = 0;
  for (const who of ["user-", "guest:"]) {
    for (const [name, status, arrange, extra, question] of noAnswer) {
      redis.clear();
      user = `${who}${n++}`;
      chat = "idle";
      claimLost = dbDown = false;
      model = { parts: text };
      await post(inChat);
      arrange();
      const got = await post(extra, question);
      // One answered first: a refund made twice would show as 0.
      check(
        `${who} ${name}: ${status}, costs nothing`,
        got === status && count(`:${user}:`) === 1 && (who !== "guest:" || count("guest-ip") === 1)
      );
    }
  }
  chat = "idle";
  claimLost = dbDown = false;

  for (const who of ["user-", "guest:"]) {
    redis.clear();
    user = `${who}ok`;
    model = { parts: text };
    await post(inChat);
    check(`${who} answer: costs one`, count(`:${user}:`) === 1 && (who !== "guest:" || count("guest-ip") === 1));
    await post(inChat, undefined, true);
    check(`${who} stopped answer: costs one`, count(`:${user}:`) === 2 && (who !== "guest:" || count("guest-ip") === 2));
    model = { parts: [...text.slice(0, 2), { type: "error", error: "cut" }] };
    await post(inChat);
    check(`${who} answer that fails after some text: costs one`, count(`:${user}:`) === 3);
  }

  redis.clear();
  model = { broken: true };
  await post(inChat);
  check("a dropped model connection marks the turn as failed", failed);

  redis.clear();
  model = {
    parts: [
      { type: "reasoning-start", id: "r" },
      { type: "reasoning-delta", id: "r", delta: "Faith is trust in Christ." },
      { type: "reasoning-end", id: "r" },
    ],
  };
  await post(inChat);
  check("reasoning alone: not sent to the client, costs nothing", !body.includes("Christ") && !body.includes("reasoning-") && count(":user") + count("guest:") === 0);

  redis.clear();
  model = { parts: text };
  for (let guest = 0; guest < 4; guest++) {
    user = `guest:full-${guest}`;
    for (let i = 0; i < 5; i++) await post(inChat);
  }
  user = "guest:late";
  check("a guest the per-IP check refuses keeps their messages", (await post(inChat)) === 429 && count(":guest:late:") === 0);
  check("and the IP counter does not grow", count("guest-ip") === 20);

  // The 30-day block changes while the model is failing.
  redis.clear();
  user = "guest:boundary";
  const block = Math.floor(realNow() / BLOCK) + 1;
  shift = (block + 1) * BLOCK - 1000 - realNow();
  model = { status: 400, before: () => (shift += 2000) };
  await post(inChat);
  check(
    "a refund after the block changed goes to the counter it was taken from",
    redis.size === 2 && [...redis].every(([key, value]) => key.endsWith(`:${block}`) && value === 0)
  );
  shift = 0;

  redis.clear();
  user = "user-redis";
  refundsFail = true;
  model = { status: 400 };
  logged.length = 0;
  check("a failed refund is logged and the request goes on", (await post(inChat)) === 200 && logged.includes("Failed to give back a chat request"));

  process.exit(failures ? 1 : 0);
}

main();
