import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { badRequestFromZod, shareRequestSchema, uuidSchema } from "@/lib/api/validation";
import { authUsers } from "@/lib/auth/schema";
import { getAuth } from "@/lib/auth/server";
import { isImpersonated } from "@/lib/auth/user";
import { isAnswer } from "@/lib/chat/feedback";
import { limitRoute } from "@/lib/chat/rate-limit";
import { getDb } from "@/lib/db";
import { conversations, messages, sharedChats } from "@/lib/db/schema";
import { linkifyInlineCitations } from "@/lib/rag/citation-links";
import { splitCitedSources } from "@/lib/rag/citation-markers";
import { safeError } from "@/lib/safe-error";
import { SITE_URL } from "@/lib/site";
import type { SharedMessage, SourceChunk } from "@/lib/types";

type StoredMessage = Pick<typeof messages.$inferSelect, "role" | "content" | "sourcesJson">;

/** What a shared chat publishes, field by field: nothing else of a message may leave. */
export function toSharedMessages(stored: StoredMessage[]): SharedMessage[] {
  return stored
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
    .map((m) => {
      if (m.role === "user") return { role: "user", text: m.content, sources: [] };
      const chunks = (m.sourcesJson ?? []).map((s) => ({ ...s, url: churchUrl(s.url) }));
      const { ordered, cited } = splitCitedSources(chunks, m.content);
      return {
        role: "assistant",
        text: linkifyInlineCitations(m.content, chunks),
        sources: ordered.slice(0, cited).map(({ chunk, index }) => toSharedSource(chunk, index + 1)),
      };
    });
}

/** A regenerated answer keeps the sources the browser sent back: only the Church's site is linked. */
function churchUrl(url = "") {
  if (!URL.canParse(url)) return undefined;
  const { origin, pathname, search, hash } = new URL(url);
  if (origin !== "https://www.churchofjesuschrist.org") return undefined;
  // It goes inside a Markdown link, which a bracket would close.
  return `${origin}${pathname}${search}${hash}`.replaceAll("(", "%28").replaceAll(")", "%29");
}

function toSharedSource(chunk: SourceChunk, n: number): SharedMessage["sources"][number] {
  const { book, chapter, verse, section, speaker, date, source, url } = chunk;
  const reference = book && `${book}${chapter ? ` ${chapter}${verse ? `:${verse}` : ""}` : ""}`;
  const title = chunk.title || reference || section || "";
  const detail = [reference, section, speaker, date].filter((part) => part && part !== title).join(" · ");
  return { n, source, title, detail, book, chapter, verse, section, speaker, date, url };
}

const shareUrl = (token: string) => `${SITE_URL}/share/${token}`;

/**
 * The owner's side of a shared chat (/api/conversations/[id]/share). GET reads, POST shares,
 * PUT refreshes the copy, DELETE closes the link; every one answers with the state it leaves.
 * PUT never shares again a chat that was closed from another device.
 * `?upTo=<answer id>` is another link, whose copy always ends with that answer. A regenerated
 * answer is the same row, so the link follows it.
 */
export async function shareResponse(req: Request, userId: string, id: string, auth = getAuth()) {
  // An admin in "enter as user" must not publish, or close, someone else's chat.
  if (await isImpersonated(req.headers, auth)) return Response.json({ error: "Forbidden" }, { status: 403 });
  if (!uuidSchema.safeParse(id).success) return new Response("Not Found", { status: 404 });

  const db = getDb();
  const [convo] = await db
    .select({ title: conversations.title, status: conversations.generationStatus })
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.clerkUserId, userId)));
  if (!convo) return new Response("Not Found", { status: 404 });

  const title = convo.title || "ChatLDS";
  const upTo = new URL(req.url).searchParams.get("upTo");
  let upToMessageId: number | null = null;
  if (upTo !== null) {
    const [answer] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.conversationId, id), isAnswer(upTo)));
    if (!answer) return new Response("Not Found", { status: 404 });
    upToMessageId = answer.id;
  }
  const thisLink =
    upToMessageId === null
      ? and(eq(sharedChats.conversationId, id), isNull(sharedChats.upToMessageId))
      : eq(sharedChats.upToMessageId, upToMessageId);
  const row = { token: sharedChats.token, title: sharedChats.title, updatedAt: sharedChats.updatedAt };
  let shared: { token: string; title: string; updatedAt: Date } | undefined;

  if (req.method === "GET") {
    [shared] = await db.select(row).from(sharedChats).where(thisLink);
  } else if (req.method === "DELETE") {
    await db.delete(sharedChats).where(thisLink);
  } else {
    const limited = await limitRoute(req, userId, "share", { user: 60 });
    if (limited) return limited;
    const body = shareRequestSchema.safeParse(await req.json().catch(() => ({})));
    if (!body.success) return badRequestFromZod(body.error);
    const { versions } = body.data;
    const stored = await db
      .select({
        id: messages.id,
        role: messages.role,
        content: messages.content,
        sourcesJson: messages.sourcesJson,
        versionsJson: messages.versionsJson,
        streamId: sql<string | null>`${messages.detailsJson}->>'streamMessageId'`,
      })
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.createdAt), asc(messages.id));
    // Without the answer it stops at, nothing: never the messages after it.
    const end = upToMessageId === null ? stored.length : stored.findIndex((m) => m.id === upToMessageId) + 1;
    // A screen left behind by another tab or a regeneration: nothing it doesn't show goes out.
    let unseen = false;
    const shown = stored.slice(0, end).map((m) => {
      const index = versions?.[m.id] ?? versions?.[m.streamId ?? ""];
      if (versions && index === undefined && m.role === "assistant" && m.content.trim()) unseen = true;
      const version = m.versionsJson?.[index ?? -1];
      return version ? { ...m, content: version.text, sourcesJson: version.sources } : m;
    });
    const copy = { title, messages: toSharedMessages(shown), updatedAt: new Date() };
    if (convo.status === "streaming" || !copy.messages.some((m) => m.role === "assistant")) {
      return Response.json({ error: "answer_not_ready" }, { status: 409 });
    }
    if (unseen) return Response.json({ error: "answer_not_on_screen" }, { status: 409 });
    [shared] = await (
      req.method === "PUT"
        ? db.update(sharedChats).set(copy).where(thisLink).returning(row).execute()
        : db
            .insert(sharedChats)
            .values({ token: randomBytes(16).toString("base64url"), conversationId: id, upToMessageId, ...copy })
            .onConflictDoUpdate(
              upToMessageId === null
                ? { target: sharedChats.conversationId, targetWhere: isNull(sharedChats.upToMessageId), set: copy }
                : { target: sharedChats.upToMessageId, set: copy }
            )
            .returning(row)
            .execute()
    ).catch((error) => {
      throw safeError("chat share", error);
    });
  }

  return Response.json(
    {
      title,
      shared: shared
        ? { url: shareUrl(shared.token), title: shared.title, updatedAt: shared.updatedAt }
        : null,
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

/** Every open link of one user, newest copy first (GET /api/conversations/shared). */
export async function sharedChatsResponse(req: Request, userId: string, auth = getAuth()) {
  if (await isImpersonated(req.headers, auth)) return Response.json({ error: "Forbidden" }, { status: 403 });
  const rows = await getDb()
    .select({
      conversationId: sharedChats.conversationId,
      upToMessageId: sharedChats.upToMessageId,
      // The question before the last answer: it tells the links of one chat apart.
      lastQuestion: sql<string | null>`left(${sharedChats.messages}->-2->>'text', 200)`,
      token: sharedChats.token,
      title: sharedChats.title,
      updatedAt: sharedChats.updatedAt,
    })
    .from(sharedChats)
    .innerJoin(conversations, eq(conversations.id, sharedChats.conversationId))
    .where(eq(conversations.clerkUserId, userId))
    .orderBy(desc(sharedChats.updatedAt));
  return Response.json(
    { items: rows.map(({ token, ...row }) => ({ ...row, url: shareUrl(token) })) },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

/** What the public page and the apps may know of a shared chat. Null for an unknown, closed or malformed code, or a banned owner. */
export async function getSharedChat(token: string) {
  if (!/^[\w-]{22}$/.test(token)) return null;
  const [chat] = await getDb()
    .select({ title: sharedChats.title, updatedAt: sharedChats.updatedAt, messages: sharedChats.messages })
    .from(sharedChats)
    .innerJoin(conversations, eq(conversations.id, sharedChats.conversationId))
    .leftJoin(
      authUsers,
      and(
        eq(authUsers.id, conversations.clerkUserId),
        authUsers.banned,
        or(isNull(authUsers.banExpires), gt(authUsers.banExpires, new Date()))
      )
    )
    .where(and(eq(sharedChats.token, token), isNull(authUsers.id)));
  return chat ?? null;
}

/**
 * GET /api/share/[token]: the public page's copy for the apps, field by field, with messages like those of
 * GET /api/conversations/[id]. There `[n]` is the n-th source: the cited ones are numbered again from 1.
 */
export async function sharedChatResponse(token: string) {
  const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
  const chat = await getSharedChat(token);
  if (!chat) return new Response("Not Found", { status: 404, headers });
  const messages = chat.messages.map(({ role, text, sources }, i) => ({
    id: i + 1,
    role,
    content:
      role === "user"
        ? text
        : text.replace(/\[\\\[(\d+)\\\]\]\([^)]*\)|\[(?:source\s+)?(\d+)\]/gi, (full, linked, bare) => {
            const at = sources.findIndex(({ n }) => n === Number(linked ?? bare));
            return at < 0 ? full : `[${at + 1}]`;
          }),
    sourcesJson: sources.map(({ source, title, book, chapter, verse, section, speaker, date, url }, at) => ({
      id: String(at + 1), source, title, book, chapter, verse, section, speaker, date, url,
    })),
  }));
  return Response.json({ title: chat.title, updatedAt: chat.updatedAt, messages }, { headers });
}
