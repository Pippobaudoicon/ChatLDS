/**
 * Shared chats: who may share, exactly what becomes public, and when it changes or goes away.
 * The SQL runs against three tables in memory, behind the fetch that Neon's driver uses.
 *
 * Run: `pnpm run test:share-chat`
 */
import { getTableConfig } from "drizzle-orm/pg-core";
import { getSharedChat, sharedChatsResponse, shareResponse, toSharedMessages } from "@/lib/chat/share";
import { sharedChats } from "@/lib/db/schema";
import type { SourceChunk } from "@/lib/types";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

process.env.DATABASE_URL = "postgresql://u:p@db.test/db";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
for (const name of ["UPSTASH_REDIS_REST", "UPSTASH_KV_REST_API"]) delete process.env[`${name}_URL`];

const CHAT = "11111111-1111-4111-8111-111111111111";
const chat = { id: CHAT, owner: "anna", title: "La carità" as string | null, status: "complete" };
const stored: { role: string; content: string; sources: Partial<SourceChunk>[] | null }[] = [];
type Share = { token: string; title: string; messages: string; updatedAt: string };
let share: Share | null = null;

globalThis.fetch = async (_url, init) => {
  const { query, params } = JSON.parse(String(init?.body)) as { query: string; params: string[] };
  const verb = query.split(" ")[0];
  const table = query.match(/(?:from|into|update) "(\w+)"/)![1];
  let rows: unknown[][] = [];
  let types = [25, 25, 1114];
  if (table === "rag_conversations") {
    if (params[0] === chat.id && params[1] === chat.owner) rows = [[chat.title, chat.status]];
  } else if (table === "rag_messages") {
    rows = stored.map((m) => [m.role, m.content, m.sources && JSON.stringify(m.sources)]);
    types = [25, 25, 3802];
  } else {
    if (verb === "insert") {
      const [token, , title, messages, updatedAt] = params;
      share = { token: share?.token ?? token, title, messages, updatedAt };
    }
    if (verb === "update" && share) share = { ...share, title: params[0], messages: params[1], updatedAt: params[2] };
    if (verb === "delete") share = null;
    const byToken = query.includes('where "rag_shared_chats"."token"');
    const found = share as Share | null;
    if (query.includes("inner join")) {
      if (found && params[0] === chat.owner) rows = [[CHAT, found.token, found.title, found.updatedAt]];
      types = [25, 25, 25, 1114];
    } else if (found && byToken && params[0] === found.token) {
      rows = [[found.title, found.messages]];
      types = [25, 3802];
    } else if (found && !byToken && verb !== "delete") {
      rows = [[found.token, found.title, found.updatedAt]];
    }
  }
  const fields = (rows[0] ?? []).map((_, i) => ({ name: `c${i}`, dataTypeID: types[i] }));
  return Response.json({ command: verb.toUpperCase(), rowCount: rows.length, rows, fields });
};

type Body = { title: string; shared: { url: string; title: string; updatedAt: string } | null };
const call = async (method: string, userId = "anna", id = CHAT) => {
  const res = await shareResponse(new Request("https://chatlds.it/x", { method }), userId, id);
  return { status: res.status, body: (res.ok ? await res.json() : null) as Body };
};
const tokenOf = (body: Body) => body.shared!.url.split("/share/")[1];
const list = async (userId = "anna") =>
  (await (await sharedChatsResponse(new Request("https://chatlds.it/x"), userId)).json()).items;
const publicTexts = async (token: string) => (await getSharedChat(token))?.messages.map((m) => m.text);

const source: Partial<SourceChunk> = {
  id: "secret-id",
  text: "secret passage",
  score: 0.91,
  language: "ita",
  source: "scriptures",
  book: "Moroni",
  chapter: 7,
  verse: "47",
  title: "Moroni 7:47",
  url: "https://www.churchofjesuschrist.org/study/x",
  topics: ["secret-topic"],
};

void (async () => {
  // The public fields, one by one.
  const row = {
    role: "assistant",
    content: "Amore puro [1], e altro [3].",
    sourcesJson: [source, { ...source, title: "not cited" }, { ...source, title: "Talk", speaker: "S. Rossi", url: "javascript:alert(1)" }],
    id: 42,
    versionsJson: [{ text: "secret version", sources: [] }],
    detailsJson: { model: "secret-model", toolNames: ["secret-tool"] },
    conversationId: CHAT,
  };
  const [answer] = toSharedMessages([row as never]);
  check(
    "exactly the public fields, cited sources only, web links only",
    same(answer, {
      role: "assistant",
      text: "Amore puro [\\[1\\]](https://www.churchofjesuschrist.org/study/x), e altro [3].",
      sources: [
        { n: 1, source: "scriptures", title: "Moroni 7:47", detail: "", url: "https://www.churchofjesuschrist.org/study/x" },
        { n: 3, source: "scriptures", title: "Talk", detail: "Moroni 7:47 · S. Rossi" },
      ],
    })
  );
  check(
    "only questions and answers, and no blank ones",
    toSharedMessages([
      { role: "system", content: "secret", sourcesJson: null },
      { role: "assistant", content: "  ", sourcesJson: null },
      { role: "user", content: "Ciao", sourcesJson: null },
    ]).length === 1
  );

  // Who, and what.
  stored.push({ role: "user", content: "Che cos'è la carità?", sources: null });
  check("nothing to share without an answer", (await call("POST")).status === 409 && !share);
  stored.push({ role: "assistant", content: "Amore puro [1].", sources: [source] });
  for (const method of ["GET", "POST", "PUT", "DELETE"]) {
    check(`${method}: someone else's chat is not found`, (await call(method, "bob")).status === 404 && !share);
  }
  check("a malformed chat id is not found", (await call("POST", "anna", "x")).status === 404);
  chat.status = "streaming";
  check("nothing is shared while an answer is being written", (await call("POST")).status === 409 && !share);
  chat.status = "complete";
  const before = await call("GET");
  check("opening the window publishes nothing", same(before.body, { title: "La carità", shared: null }) && !share);
  check("an update never publishes a chat that is not shared", (await call("PUT")).body.shared === null && !share);

  const first = tokenOf((await call("POST")).body);
  check("the code is random and not the chat's id", /^[\w-]{22}$/.test(first) && !first.includes(CHAT.slice(0, 8)));
  check("the owner finds the same link again", tokenOf((await call("GET")).body) === first);
  const [link] = await list();
  check("and in the list of their links", tokenOf({ title: "", shared: link }) === first && link.conversationId === CHAT);
  check("nobody else's list has it", (await list("bob")).length === 0);
  const page = await getSharedChat(first);
  check(
    "the page knows only the title and the messages",
    same(Object.keys(page!), ["title", "messages"]) && !/secret|anna|11111111/.test(JSON.stringify(page))
  );

  // A copy: later messages and edits wait for the owner's update.
  const asShared = await publicTexts(first);
  stored[1].content = "Risposta rigenerata.";
  stored.push({ role: "user", content: "Una cosa privata", sources: null });
  chat.title = "Titolo nuovo";
  check("new and regenerated messages don't show", same(await publicTexts(first), asShared) && asShared?.length === 2);
  check("nor does a new title", (await getSharedChat(first))?.title === "La carità");
  const updated = await call("PUT");
  check("an update keeps the link", tokenOf(updated.body) === first && updated.body.shared!.title === "Titolo nuovo");
  check("and publishes the chat as it is now", same(await publicTexts(first), [stored[0].content, "Risposta rigenerata.", "Una cosa privata"]));

  // Closing.
  check("stop sharing", (await call("DELETE")).body.shared === null && (await getSharedChat(first)) === null);
  check("and the list is empty", (await list()).length === 0);
  check("stopping twice is fine", (await call("DELETE")).status === 200);
  const second = tokenOf((await call("POST")).body);
  check("sharing again makes a new link; the old one stays closed", second !== first && (await getSharedChat(first)) === null);
  for (const token of ["", "x", CHAT, `${second}x`, "../../etc/passwd"]) {
    check(`unknown or malformed code: ${token || "(empty)"}`, (await getSharedChat(token)) === null);
  }
  const [foreignKey] = getTableConfig(sharedChats).foreignKeys;
  check(
    "deleting the chat (and so the account) deletes its share",
    foreignKey.onDelete === "cascade" && getTableConfig(foreignKey.reference().foreignTable).name === "rag_conversations"
  );

  if (failures > 0) process.exit(1);
  console.log("\nAll share tests passed");
})();
