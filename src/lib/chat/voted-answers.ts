/**
 * The answers one user voted on, for the admin app (`GET /api/auth/admin/voted-answers`).
 * Only votes cast from `READABLE_FROM` on. Question, answer and comment are only the copies on the
 * vote. Votes keep no copy of the sources, so those are the rated message's: of that user's
 * conversation; if it was regenerated, only while its text is the voted one.
 * No other column of `rag_messages` is selected. Don't cache or log what this returns.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, messageFeedback, messages } from "@/lib/db/schema";
import type { SourceChunk } from "@/lib/types";

const LIMIT = 50;

// Earlier votes were cast under a privacy policy that did not say the operator reads them. This date
// must never be earlier than the day the new text is live on chatlds.it (check it at the release).
// Voting again rewrites the whole vote and its `created_at`, so it counts as a new one.
// Noon UTC: by then it is December 26, the day the policy gives, nearly everywhere.
const READABLE_FROM = new Date("2026-12-26T12:00:00Z");

// Only a regenerate changes a stored answer, and it adds to `versions_json`. So a message that was
// never regenerated is the voted one, whatever text the client sent (Android drops the [n] marks).
const stillVoted = sql`(coalesce(jsonb_array_length(${messages.versionsJson}), 0) <= 1 or btrim(${messages.content}, E' \\t\\r\\n') = ${messageFeedback.answerText})`;

/** What names a source and where it is: never its text. */
function sourceLink({ source, title, book, chapter, verse, section, date, url }: SourceChunk) {
  const reference = book && `${book}${chapter ? ` ${chapter}` : ""}${verse ? `:${verse}` : ""}`;
  return { label: [title, reference, section, date].filter(Boolean).join(" · ") || source, url: url ?? null };
}

export async function votedAnswers(userId: string) {
  const rows = await getDb()
    .select({
      id: messageFeedback.id,
      feedback: messageFeedback.feedback,
      createdAt: messageFeedback.createdAt,
      comment: messageFeedback.comment,
      question: messageFeedback.question,
      answer: messageFeedback.answerText,
      sources: messages.sourcesJson,
    })
    .from(messageFeedback)
    .leftJoin(
      conversations,
      and(eq(conversations.id, messageFeedback.conversationId), eq(conversations.clerkUserId, messageFeedback.clerkUserId))
    )
    .leftJoin(
      messages,
      and(
        eq(messages.id, messageFeedback.assistantMessageId),
        eq(messages.conversationId, conversations.id),
        eq(messages.role, "assistant"),
        stillVoted
      )
    )
    .where(and(eq(messageFeedback.clerkUserId, userId), gte(messageFeedback.createdAt, READABLE_FROM)))
    .orderBy(desc(messageFeedback.createdAt))
    .limit(LIMIT);

  return rows.map(({ sources, comment, question, answer, ...vote }) => ({
    ...vote,
    comment: comment ?? "",
    question: question ?? "",
    answer: answer ?? "",
    sources: (sources ?? []).map(sourceLink),
  }));
}
