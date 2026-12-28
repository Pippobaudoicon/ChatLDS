import { randomBytes } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { uuidSchema } from "@/lib/api/validation";
import { getAuth } from "@/lib/auth/server";
import { isImpersonated } from "@/lib/auth/user";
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
      // A regenerated answer keeps the sources the browser sent back: only web links go out.
      const chunks = (m.sourcesJson ?? []).map((s) => ({ ...s, url: s.url?.startsWith("https://") ? s.url : undefined }));
      const { ordered, cited } = splitCitedSources(chunks, m.content);
      return {
        role: "assistant",
        text: linkifyInlineCitations(m.content, chunks),
        sources: ordered.slice(0, cited).map(({ chunk, index }) => toSharedSource(chunk, index + 1)),
      };
    });
}

function toSharedSource(chunk: SourceChunk, n: number): SharedMessage["sources"][number] {
  const { book, chapter, verse, section, speaker, date, source, url } = chunk;
  const reference = book && `${book}${chapter ? ` ${chapter}${verse ? `:${verse}` : ""}` : ""}`;
  const title = chunk.title || reference || section || "";
  const detail = [reference, section, speaker, date].filter((part) => part && part !== title).join(" · ");
  return { n, source, title, detail, url };
}

const shareUrl = (token: string) => `${SITE_URL}/share/${token}`;

/**
 * The owner's side of a shared chat (/api/conversations/[id]/share). GET reads, POST shares,
 * PUT refreshes the copy, DELETE closes the link; every one answers with the state it leaves.
 * PUT never shares again a chat that was closed from another device.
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
  const ofChat = eq(sharedChats.conversationId, id);
  const row = { token: sharedChats.token, title: sharedChats.title, updatedAt: sharedChats.updatedAt };
  let shared: { token: string; title: string; updatedAt: Date } | undefined;

  if (req.method === "GET") {
    [shared] = await db.select(row).from(sharedChats).where(ofChat);
  } else if (req.method === "DELETE") {
    await db.delete(sharedChats).where(ofChat);
  } else {
    const limited = await limitRoute(req, userId, "share", { user: 60 });
    if (limited) return limited;
    const stored = await db
      .select({ role: messages.role, content: messages.content, sourcesJson: messages.sourcesJson })
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.createdAt), asc(messages.id));
    const copy = { title, messages: toSharedMessages(stored), updatedAt: new Date() };
    if (convo.status === "streaming" || !copy.messages.some((m) => m.role === "assistant")) {
      return Response.json({ error: "answer_not_ready" }, { status: 409 });
    }
    [shared] = await (
      req.method === "PUT"
        ? db.update(sharedChats).set(copy).where(ofChat).returning(row).execute()
        : db
            .insert(sharedChats)
            .values({ token: randomBytes(16).toString("base64url"), conversationId: id, ...copy })
            .onConflictDoUpdate({ target: sharedChats.conversationId, set: copy })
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

/** What the public page may know of a shared chat. Null for an unknown, closed or malformed code. */
export async function getSharedChat(token: string) {
  if (!/^[\w-]{22}$/.test(token)) return null;
  const [chat] = await getDb()
    .select({ title: sharedChats.title, messages: sharedChats.messages })
    .from(sharedChats)
    .where(eq(sharedChats.token, token));
  return chat ?? null;
}
