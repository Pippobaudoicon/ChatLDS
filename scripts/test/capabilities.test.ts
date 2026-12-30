/**
 * What each plan can do (`src/lib/billing/capabilities.ts`), from the user's subscription to the
 * routes that apply it: chat, search, memory refresh, and the billing API the apps read. The real
 * routes run; auth, subscriptions, the database, retrieval and memory are stubbed, the network is off.
 *
 * Run: `pnpm run test:capabilities`
 */
import { ALL_SOURCES, SUPER_SOURCES } from "@/lib/types";
import { captureConsole } from "./capture-console";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Set as on Vercel, where the tests run before every build: a client left without a stub reaches `fetch`.
process.env.DATABASE_URL = "postgresql://u:p@db.test/db";
process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "t";
const networkCalls: string[] = [];
globalThis.fetch = async (url) => {
  networkCalls.push(new URL(String(url)).host);
  throw new Error("no network in this test");
};

function stub(id: string, exports: object) {
  const path = require.resolve(id);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}

const GUEST = "guest:3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f";
const users = { guest: GUEST, free: "free", pro: "pro", "failed lookup": "down" };
let user = "";

const down = () => Promise.reject(new Error("database down"));
const web = [{ status: "active", currentPeriodEnd: new Date(Date.now() + 864e5), subscriptionId: "s", cancelAtPeriodEnd: false }];
const play = { findByUser: async (id: string) => (id === "down" ? down() : []) } as never;
const webRows = async (id: string) => (id === "down" ? down() : id === "pro" ? web : []) as never;

// Every query builder call returns itself; awaiting it gives no rows, `returning` one.
const query: unknown = new Proxy(() => {}, {
  get: (_, key) => {
    if (key === "then") return (resolve: (rows: unknown[]) => void) => resolve([]);
    return () => (key === "returning" ? Promise.resolve([{ id: "c1", title: null }]) : query);
  },
});
const db = {
  query: { userSettings: { findFirst: async () => undefined }, conversations: { findFirst: async () => undefined } },
  insert: () => query,
  update: () => query,
  select: () => query,
  batch: async (queries: unknown[]) => queries.map(() => []),
};

type RagOptions = { sources: string[]; maxRetrievalCalls: number };
let seen: { chat?: RagOptions; search?: string[]; refreshed?: boolean } = {};
stub("next/server", { after: () => {} });
stub("@/lib/db", { getDb: () => db });
stub("@/lib/billing/plan-limits", {
  planLimits: async () => {
    const limits = { chatRequests: 1, searchRequests: 1, maxSources: 10 };
    return { guest: limits, free: limits, pro: limits };
  },
});
stub("@/lib/auth/user", { getUserId: async () => (user === GUEST ? null : user) });
stub("@/lib/billing/limits", {
  planLimiter: () => null,
  getBillingUsageSummary: async () => ({ chat: { available: false }, search: { available: false } }),
});
stub("@/lib/chat/rate-limit", { getChatRateLimiter: () => null, limitRoute: async () => null });
stub("@/lib/chat/resumable-stream", { getChatStreamContext: () => null });
stub("@/lib/memory/conversation-memory", {
  getUserMemoryBrief: async () => "",
  getUserMemorySnapshot: async () => ({}),
  refreshUserMemory: async () => ((seen.refreshed = true), {}),
});
stub("@/lib/rag/language-routing", {
  getIndexLanguage: () => "eng",
  handbookLanguage: () => "eng",
  routeQueryLanguage: async (searchQuery: string) => ({ searchQuery, indexLanguage: "eng" }),
});
stub("@/lib/rag/retriever", { retrieve: async (_query: string, sources: string[]) => ((seen.search = sources), []) });
stub("@/lib/rag/tools", {
  createRagTools: (options: RagOptions) => {
    seen.chat = options;
    throw new Error("seen enough"); // before the model is called
  },
});

const expected = {
  guest: { chatSources: ALL_SOURCES, studySources: [], maxStudyExcerpts: 0, retrievalCalls: 1, refreshMemory: false },
  free: { chatSources: SUPER_SOURCES, studySources: [], maxStudyExcerpts: 0, retrievalCalls: 1, refreshMemory: false },
  pro: { chatSources: SUPER_SOURCES, studySources: [], maxStudyExcerpts: 0, retrievalCalls: 2, refreshMemory: true },
};

async function main() {
  // The real ones, loaded only now: an import at the top would load the real database before its stub.
  const guest = await import("@/lib/auth/guest");
  const entitlements = await import("@/lib/billing/entitlements");
  const session = (id: string) => entitlements.getSessionEntitlements(id, play, webRows);
  const billing = (id: string) => entitlements.getBillingEntitlements(id, play, webRows);
  stub("@/lib/auth/guest", { ...guest, getViewer: async () => ({ userId: user }) });
  stub("@/lib/billing/entitlements", { ...entitlements, getSessionEntitlements: session, getBillingEntitlements: billing });
  const chat = await import("@/app/api/chat/route");
  const search = await import("@/app/api/search/route");
  const memory = await import("@/app/api/memory/route");
  const subscription = await import("@/app/api/billing/subscription/route");

  for (const [name, id] of Object.entries(users)) {
    user = id;
    const plan = name === "failed lookup" ? "free" : (name as keyof typeof expected);
    const can = expected[plan];

    seen = {};
    const { result } = await captureConsole(async () => {
      const ask = { messages: [{ role: "user", parts: [{ type: "text", text: "What is faith?" }] }], sources: SUPER_SOURCES };
      await chat.POST(new Request("http://test/api/chat", { method: "POST", body: JSON.stringify(ask) })).catch(() => {});
      return {
        session: await session(id),
        overview: await (await subscription.GET()).json(),
        search: await search.GET(new Request(`http://test/api/search?q=faith&sources=${SUPER_SOURCES}`)),
        memory: await memory.POST(new Request("http://test/api/memory", { method: "POST" })),
      };
    });

    check(`${name}: ${plan} capabilities`, result.session.plan === plan && same(result.session.capabilities, can));
    check(
      `${name}: in the billing API, next to the fields already there`,
      same(result.overview.capabilities, can) &&
        result.overview.plan === plan &&
        ["isPro", "billingConfigured", "billingStatus", "subscription", "limits", "play", "usage"].every((key) => key in result.overview)
    );
    check(
      `${name}: chat asked for every collection searches ${can.chatSources.length}, ${can.retrievalCalls} topic search(es)`,
      same(seen.chat?.sources, can.chatSources) && seen.chat?.maxRetrievalCalls === can.retrievalCalls
    );
    if (plan === "guest") {
      check("guest: search and memory still need an account", result.search.status === 401 && result.memory.status === 401 && !seen.search && !seen.refreshed);
      continue;
    }
    check(`${name}: search keeps every collection asked for`, result.search.status === 200 && same(seen.search, SUPER_SOURCES));
    check(
      `${name}: memory refresh ${can.refreshMemory ? "runs" : "refused"}`,
      result.memory.status === (can.refreshMemory ? 200 : 403) && !!seen.refreshed === can.refreshMemory
    );
  }
  check(`no network call${networkCalls.length ? `: ${networkCalls}` : ""}`, networkCalls.length === 0);
  process.exit(failures ? 1 : 0);
}

main();
