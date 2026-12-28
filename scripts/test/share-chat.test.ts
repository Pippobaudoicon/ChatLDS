/**
 * Shared chats: who may share, exactly what becomes public, and when it changes or goes away.
 * The SQL runs against three tables in memory, behind the fetch that Neon's driver uses.
 *
 * Run: `pnpm run test:share-chat`
 */
import { getTableConfig } from "drizzle-orm/pg-core";
import { getSharedChat, sharedChatResponse, sharedChatsResponse, shareResponse, toSharedMessages } from "@/lib/chat/share";
import { sharedChats } from "@/lib/db/schema";
import { GET as assetLinks } from "@/app/.well-known/assetlinks.json/route";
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
type Version = { text: string; sources: Partial<SourceChunk>[] };
type Stored = { id: number; role: string; content: string; sources: Partial<SourceChunk>[] | null; versions?: Version[]; streamId?: string };
const stored: Stored[] = [];
type Share = { token: string; upTo: string | null; title: string; messages: string; updatedAt: string };
let shares: Share[] = [];
/** The owner's ban: until a date, or null for good. */
let ban: { expires: string | null } | undefined;

globalThis.fetch = async (_url, init) => {
  const { query, params } = JSON.parse(String(init?.body)) as { query: string; params: string[] };
  const verb = query.split(" ")[0];
  const table = query.match(/(?:from|into|update) "(\w+)"/)![1];
  let rows: unknown[][] = [];
  let types = [25, 25, 1114];
  if (table === "rag_conversations") {
    if (params[0] === chat.id && params[1] === chat.owner) rows = [[chat.title, chat.status]];
  } else if (table === "rag_messages" && query.includes('"role" = ')) {
    const [conversationId, role, id, streamId] = params;
    rows = stored
      .filter((m) => conversationId === CHAT && m.role === role && (String(m.id) === id || m.streamId === streamId))
      .map((m) => [m.id]);
    types = [23];
  } else if (table === "rag_messages") {
    const json = (value: unknown) => (value ? JSON.stringify(value) : null);
    rows = stored.map((m) => [m.id, m.role, m.content, json(m.sources), json(m.versions), m.streamId ?? null]);
    types = [23, 25, 25, 3802, 3802, 25];
  } else if (query.includes('left join "auth_users"')) {
    const [now, token] = params;
    const banned = ban && (ban.expires === null || ban.expires > now);
    rows = shares.filter((s) => s.token === token && !banned).map((s) => [s.title, s.updatedAt, s.messages]);
    types = [25, 1114, 3802];
  } else if (query.includes("inner join")) {
    if (params[0] === chat.owner) {
      rows = shares.map((s) => [CHAT, s.upTo, JSON.parse(s.messages).at(-2)?.text ?? null, s.token, s.title, s.updatedAt]);
    }
    types = [25, 23, 25, 25, 25, 1114];
  } else {
    let upTo: string | null = query.includes("is null") ? null : params.at(-1)!;
    if (verb === "insert") {
      const [token, , end, title, messages, updatedAt] = params;
      upTo = end;
      if (!shares.some((s) => s.upTo === upTo)) shares.push({ token, upTo, title, messages, updatedAt });
      shares = shares.map((s) => (s.upTo === upTo ? { ...s, title, messages, updatedAt } : s));
    }
    if (verb === "update") {
      const [title, messages, updatedAt] = params;
      shares = shares.map((s) => (s.upTo === upTo ? { ...s, title, messages, updatedAt } : s));
    }
    if (verb === "delete") shares = shares.filter((s) => s.upTo !== upTo);
    else rows = shares.filter((s) => s.upTo === upTo).map((s) => [s.token, s.title, s.updatedAt]);
  }
  const fields = (rows[0] ?? []).map((_, i) => ({ name: `c${i}`, dataTypeID: types[i] }));
  return Response.json({ command: verb.toUpperCase(), rowCount: rows.length, rows, fields });
};

type Body = { title: string; shared: { url: string; title: string; updatedAt: string } | null };
const call = async (method: string, userId = "anna", id = CHAT, upTo?: string | number, versions?: Record<string, unknown>) => {
  const url = `https://chatlds.it/x${upTo === undefined ? "" : `?upTo=${upTo}`}`;
  const body = versions && JSON.stringify({ versions });
  const res = await shareResponse(new Request(url, { method, body }), userId, id);
  const answer = res.status === 404 ? null : await res.json();
  return { status: res.status, error: answer?.error as string | undefined, body: answer as Body };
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
  const verse = { book: "Moroni", chapter: 7, verse: "47" };
  const [answer] = toSharedMessages([row as never]);
  check(
    "exactly the public fields, cited sources only, web links only",
    same(answer, {
      role: "assistant",
      text: "Amore puro [\\[1\\]](https://www.churchofjesuschrist.org/study/x), e altro [3].",
      sources: [
        { n: 1, source: "scriptures", title: "Moroni 7:47", detail: "", ...verse, url: "https://www.churchofjesuschrist.org/study/x" },
        { n: 3, source: "scriptures", title: "Talk", detail: "Moroni 7:47 · S. Rossi", ...verse, speaker: "S. Rossi" },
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
  stored.push({ id: 1, role: "user", content: "Che cos'è la carità?", sources: null });
  check("nothing to share without an answer", (await call("POST")).status === 409 && !shares.length);
  stored.push({ id: 2, role: "assistant", content: "Amore puro [1].", sources: [source] });
  for (const method of ["GET", "POST", "PUT", "DELETE"]) {
    check(`${method}: someone else's chat is not found`, (await call(method, "bob")).status === 404 && !shares.length);
  }
  check("a malformed chat id is not found", (await call("POST", "anna", "x")).status === 404);
  chat.status = "streaming";
  check("nothing is shared while an answer is being written", (await call("POST")).status === 409 && !shares.length);
  chat.status = "complete";
  const before = await call("GET");
  check("opening the window publishes nothing", same(before.body, { title: "La carità", shared: null }) && !shares.length);
  check("an update never publishes a chat that is not shared", (await call("PUT")).body.shared === null && !shares.length);

  const first = tokenOf((await call("POST")).body);
  check("the code is random and not the chat's id", /^[\w-]{22}$/.test(first) && !first.includes(CHAT.slice(0, 8)));
  check("the owner finds the same link again", tokenOf((await call("GET")).body) === first);
  const [link] = await list();
  check("and in the list of their links", tokenOf({ title: "", shared: link }) === first && link.conversationId === CHAT);
  check("nobody else's list has it", (await list("bob")).length === 0);
  const page = await getSharedChat(first);
  check(
    "the page knows only the title, the date and the messages",
    same(Object.keys(page!), ["title", "updatedAt", "messages"]) && !/secret|anna|11111111/.test(JSON.stringify(page))
  );

  // The same copy for the apps.
  const api = async (token: string) => {
    const res = await sharedChatResponse(token);
    const text = await res.text();
    const uncached = res.headers.get("cache-control") === "private, no-store" && res.headers.get("x-robots-tag") === "noindex, nofollow";
    return { status: res.status, text, uncached, body: res.ok ? JSON.parse(text) : null };
  };
  const url = "https://www.churchofjesuschrist.org/study/x";
  const forApps = await api(first);
  check(
    "the apps get exactly these fields, as chat messages",
    same(forApps.body, {
      title: "La carità",
      updatedAt: page!.updatedAt,
      messages: [
        { id: 1, role: "user", content: "Che cos'è la carità?", sourcesJson: [] },
        { id: 2, role: "assistant", content: "Amore puro [1].", sourcesJson: [{ id: "1", source: "scriptures", title: "Moroni 7:47", ...verse, url }] },
      ],
    })
  );
  check("nothing private in it, never cached or indexed", forApps.uncached && !/secret|anna|11111111/.test(forApps.text));
  const copy = shares[0].messages;
  shares[0].messages = JSON.stringify([
    { role: "user", text: "Vedi [3]", sources: [] },
    ...toSharedMessages([{ ...row, content: "Uno [3], due [Source 2][3], fuori [9]." } as never]),
  ]);
  const { messages: renumbered } = (await api(first)).body;
  check(
    "`[n]` is the n-th source, linked or not; a question stays as it was",
    renumbered[0].content === "Vedi [3]" &&
      renumbered[1].content === "Uno [2], due [1][2], fuori [9]." &&
      same(renumbered[1].sourcesJson.map((s: SourceChunk) => s.title), ["not cited", "Talk"])
  );
  shares[0].messages = copy;

  // A copy: later messages and edits wait for the owner's update.
  const asShared = await publicTexts(first);
  stored[1].content = "Risposta rigenerata.";
  stored.push({ id: 3, role: "user", content: "Una cosa privata", sources: null });
  chat.title = "Titolo nuovo";
  check("new and regenerated messages don't show", same(await publicTexts(first), asShared) && asShared?.length === 2);
  check("nor does a new title", (await getSharedChat(first))?.title === "La carità");
  const updated = await call("PUT");
  check("an update keeps the link", tokenOf(updated.body) === first && updated.body.shared!.title === "Titolo nuovo");
  check("and publishes the chat as it is now", same(await publicTexts(first), [stored[0].content, "Risposta rigenerata.", "Una cosa privata"]));

  // Closing.
  check("stop sharing", (await call("DELETE")).body.shared === null && (await getSharedChat(first)) === null);
  const closed = await api(first);
  check("nor do the apps find it", closed.status === 404 && closed.text === "Not Found" && closed.uncached);
  check("and the list is empty", (await list()).length === 0);
  check("stopping twice is fine", (await call("DELETE")).status === 200);
  const second = tokenOf((await call("POST")).body);
  check("sharing again makes a new link; the old one stays closed", second !== first && (await getSharedChat(first)) === null);
  for (const token of ["", "x", CHAT, `${second}x`, "../../etc/passwd"]) {
    check(`unknown or malformed code: ${token || "(empty)"}`, (await getSharedChat(token)) === null && (await api(token)).status === 404);
  }
  const cascades = getTableConfig(sharedChats).foreignKeys.map(
    (key) => key.onDelete === "cascade" && getTableConfig(key.reference().foreignTable).name
  );
  check("deleting the chat (and so the account), or the answer a link stops at, deletes it", same(cascades, ["rag_conversations", "rag_messages"]));

  // Up to one answer: its own link, and never a message more.
  stored.push({ id: 4, role: "assistant", content: "Risposta privata.", sources: null, streamId: "s4" });
  const wholeTexts = await publicTexts(second);
  const upTo2 = tokenOf((await call("POST", "anna", CHAT, 2)).body);
  const start = [stored[0].content, stored[1].content];
  check("up to an answer: from the start through that answer", same(await publicTexts(upTo2), start));
  check("another link: the whole chat's stays as it was", upTo2 !== second && same(await publicTexts(second), wholeTexts));
  const upTo4 = tokenOf((await call("POST", "anna", CHAT, "s4")).body);
  check("an answer of this session goes by its stream's id", (await publicTexts(upTo4))?.length === 4);
  check("and its stored id finds the same link", tokenOf((await call("GET", "anna", CHAT, 4)).body) === upTo4);
  check("one link for each point", tokenOf((await call("POST", "anna", CHAT, 2)).body) === upTo2 && shares.length === 3);
  check("the list tells them apart", same((await list()).map((l: { upToMessageId: number | null }) => l.upToMessageId), [null, 2, 4]));
  stored.push({ id: 5, role: "user", content: "Ancora più privata", sources: null });
  stored[1].content = "Rigenerata ancora.";
  await call("PUT", "anna", CHAT, 2);
  check("an update follows a regenerated answer but never goes past it", same(await publicTexts(upTo2), [start[0], "Rigenerata ancora."]));
  check("and leaves the other links alone", (await publicTexts(upTo4))?.[1] === start[1] && same(await publicTexts(second), wholeTexts));
  for (const end of [1, 99, "x", ""]) {
    check(`not an answer of this chat: ${end || "(empty)"}`, (await call("POST", "anna", CHAT, end)).status === 404 && shares.length === 3);
  }
  for (const method of ["GET", "POST", "PUT", "DELETE"]) {
    check(`${method} up to an answer: someone else's chat is not found`, (await call(method, "bob", CHAT, 2)).status === 404);
  }
  await call("DELETE", "anna", CHAT, 2);
  check("each link closes on its own", !(await getSharedChat(upTo2)) && !!(await getSharedChat(upTo4)) && !!(await getSharedChat(second)));

  // The version on the owner's screen.
  stored[1].versions = [{ text: "Prima versione [1].", sources: [source] }, { text: "Rigenerata ancora.", sources: [] }];
  stored[3].versions = [{ text: "Vecchia.", sources: [] }, { text: "Risposta privata.", sources: [] }];
  const publishedWith = async (versions?: Record<string, unknown>) => {
    const { status } = await call("PUT", "anna", CHAT, 4, versions);
    return status === 200 && [(await publicTexts(upTo4))?.[1], (await publicTexts(upTo4))?.[3]];
  };
  check("the latest version when none is named", same(await publishedWith(), ["Rigenerata ancora.", "Risposta privata."]));
  check(
    "the version on screen, by stored or stream id, with its own sources",
    same(await publishedWith({ 2: 0, s4: 0 }), ["Prima versione [\\[1\\]](https://www.churchofjesuschrist.org/study/x).", "Vecchia."]) &&
      (await getSharedChat(upTo4))?.messages[1].sources.length === 1
  );
  check("a version that doesn't exist: the latest", same(await publishedWith({ 2: 7, 4: 1 }), ["Rigenerata ancora.", "Risposta privata."]));
  check("the browser can't send a text", (await publishedWith({ 2: "Testo inventato" })) === false);

  // An answer that isn't on the owner's screen: nothing goes out.
  const refused = async (method: string, upTo: number | undefined, versions: Record<string, number>) => {
    const before = JSON.stringify(shares);
    const { status, error } = await call(method, "anna", CHAT, upTo, versions);
    return status === 409 && error === "answer_not_on_screen" && JSON.stringify(shares) === before;
  };
  for (const [name, upTo] of [["whole chat", undefined], ["up to an answer", 4]] as const) {
    check(`update, ${name}: refused with an answer missing`, await refused("PUT", upTo, { 2: 0 }));
    check(`update, ${name}: refused when another tab regenerated one`, await refused("PUT", upTo, { 2: 0, "old-stream": 0 }));
    check(`update, ${name}: refused when no answer is on screen`, await refused("PUT", upTo, {}));
  }
  await call("DELETE");
  check("create, whole chat: refused", await refused("POST", undefined, { s4: 0 }));
  await call("DELETE", "anna", CHAT, 2);
  check("create, up to an answer: refused", await refused("POST", 2, { s4: 0 }));
  check("only the answers up to that one count", (await call("POST", "anna", CHAT, 2, { 2: 0 })).status === 200);
  check("without `versions` it publishes as before", (await call("POST")).status === 200);
  chat.status = "streaming";
  check("an answer being written has its own code", (await call("PUT", "anna", CHAT, undefined, {})).error === "answer_not_ready");
  chat.status = "complete";
  const saved = [stored[1].versions, stored[3].versions];
  stored[1].versions = stored[3].versions = undefined;
  check("an old chat without stored versions: refused too", await refused("PUT", 4, { 2: 0 }));
  check("and published when every answer is there", same(await publishedWith({ 2: 0, 4: 0 }), ["Rigenerata ancora.", "Risposta privata."]));
  [stored[1].versions, stored[3].versions] = saved;

  // A banned owner.
  ban = { expires: null };
  const whole = tokenOf((await call("GET")).body);
  check("a banned owner's links are not found", !(await getSharedChat(whole)) && !(await getSharedChat(upTo4)) && (await api(whole)).status === 404);
  ban = { expires: new Date(Date.now() - 1000).toISOString() };
  check("they come back when the ban ends", !!(await getSharedChat(whole)));

  // Forged source addresses.
  const linkOf = (url: string) => toSharedMessages([{ role: "assistant", content: "x [1]", sourcesJson: [{ ...source, url }] } as never])[0].sources[0].url;
  for (const url of [
    "https://www.churchofjesuschrist.org.evil.example/x",
    "https://www.churchofjesuschrist.org@evil.example/x",
    "https://evil.example/https://www.churchofjesuschrist.org/",
    "https://churchofjesuschrist.org/x",
    "http://www.churchofjesuschrist.org/x",
    "javascript:alert(1)",
    "",
  ]) {
    check(`no link to ${url || "(empty)"}`, linkOf(url) === undefined);
  }
  check(
    "a bracket can't open another link in the text",
    linkOf("https://www.churchofjesuschrist.org/a)[x](https://evil.example") === "https://www.churchofjesuschrist.org/a%29[x]%28https://evil.example"
  );

  // Which app may open the links, by deployment.
  const apps = async (env?: string) => {
    if (env) process.env.VERCEL_ENV = env;
    else delete process.env.VERCEL_ENV;
    const statements = await assetLinks().json();
    return statements.map((s: { relation: string[]; target: { package_name: string; sha256_cert_fingerprints: string[] } }) => [
      ...s.relation, s.target.package_name, s.target.sha256_cert_fingerprints.filter((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f)).length,
    ]);
  };
  const all = "delegate_permission/common.handle_all_urls";
  check("production: only the Play app, with its three keys", same(await apps("production"), [[all, "it.chatlds.app", 3]]));
  for (const env of ["preview", undefined]) check(`${env ?? "local"}: only the dev app`, same(await apps(env), [[all, "it.chatlds.app.dev", 1]]));

  if (failures > 0) process.exit(1);
  console.log("\nAll share tests passed");
})();
