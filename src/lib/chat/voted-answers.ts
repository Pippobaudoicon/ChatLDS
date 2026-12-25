/**
 * The answers one user voted on, for the admin app (`GET /api/auth/admin/voted-answers`).
 * Question, answer and comment are only the copies on the vote. The sources are its own copy
 * (older rows) or, since votes keep none, those of the rated message: of that user's
 * conversation, and only while its text is still the voted one (not after a regenerate).
 * No other column of `rag_messages` is selected. Don't cache or log what this returns.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, messageFeedback, messages } from "@/lib/db/schema";
import type { SourceChunk } from "@/lib/types";

const LIMIT = 50;

// What the vote stored: trimmed, and cut at 12,000 characters as the browser counts them
// (an emoji is two there, one here, so a cut text is over 5,000 here even if it is mostly emoji).
const votedText = sql`btrim(${messages.content}, E' \\t\\r\\n')`;
const stillVoted = sql`(${votedText} = ${messageFeedback.answerText} or (length(${messageFeedback.answerText}) > 5000 and strpos(${votedText}, ${messageFeedback.answerText}) = 1))`;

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
      voteSources: messageFeedback.sourcesJson,
      messageSources: messages.sourcesJson,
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
    .where(eq(messageFeedback.clerkUserId, userId))
    .orderBy(desc(messageFeedback.createdAt))
    .limit(LIMIT);

  return rows.map(({ voteSources, messageSources, comment, question, answer, ...vote }) => ({
    ...vote,
    comment: comment ?? "",
    question: question ?? "",
    answer: answer ?? "",
    sources: (voteSources?.length ? voteSources : (messageSources ?? [])).map(sourceLink),
  }));
}
