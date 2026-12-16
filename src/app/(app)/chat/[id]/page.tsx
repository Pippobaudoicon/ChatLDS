import { notFound } from "next/navigation";
import { getViewer, isGuestId } from "@/lib/auth/guest";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { conversations, messageFeedback, messages } from "@/lib/db/schema";
import { ChatInterface } from "@/components/chat/ChatInterface";
import { uuidSchema } from "@/lib/api/validation";
import { getUserPreferences } from "@/lib/db/user-settings";
import { coerceResponseStyle } from "@/lib/rag/system-prompt";
import type { AssistantVersion } from "@/lib/types";
import type { UIMessage } from "ai";
import { isChatStreamResumeConfigured } from "@/lib/chat/resumable-stream";

interface Props {
  params: Promise<{ id: string }>;
}

export default async function ConversationPage({ params }: Props) {
  const { id } = await params;
  const { userId } = await getViewer();

  if (!userId) notFound();
  if (!uuidSchema.safeParse(id).success) notFound();

  const db = getDb();
  const convo = await db.query.conversations.findFirst({
    where: and(
      eq(conversations.id, id),
      eq(conversations.clerkUserId, userId)
    ),
  });

  if (!convo) notFound();

  const msgs = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, convo.id))
    .orderBy(asc(messages.createdAt), asc(messages.id));

  // Map DB messages to UIMessage format for AI SDK useChat initialMessages
  // Include sources for assistant messages so they can be displayed in the UI
  const initialMessages: UIMessage[] = msgs.map((msg) => ({
    id: String(msg.id),
    role: msg.role as "user" | "assistant",
    content: msg.content,
    parts: [{ type: "text" as const, text: msg.content }],
    createdAt: msg.createdAt,
    metadata:
      msg.sourcesJson || msg.versionsJson || msg.detailsJson
        ? {
            sources: msg.sourcesJson ?? undefined,
            versions: msg.versionsJson ?? undefined,
            details: msg.detailsJson ?? undefined,
          }
        : undefined,
  }));

  const initialMessageVersions: Record<string, AssistantVersion[]> = Object.fromEntries(
    msgs
      .filter((msg) => msg.role === "assistant" && !!msg.versionsJson && msg.versionsJson.length > 0)
      .map((msg) => [String(msg.id), msg.versionsJson as AssistantVersion[]])
  );

  const initialAssistantVersions: AssistantVersion[][] = msgs
    .filter((msg) => msg.role === "assistant")
    .map((msg) => (msg.versionsJson as AssistantVersion[] | null) ?? []);

  const feedbackRows = await db
    .select({
      assistantMessageId: messageFeedback.assistantMessageId,
      feedback: messageFeedback.feedback,
      comment: messageFeedback.comment,
      createdAt: messageFeedback.createdAt,
    })
    .from(messageFeedback)
    .where(
      and(
        eq(messageFeedback.conversationId, convo.id),
        eq(messageFeedback.clerkUserId, userId)
      )
    )
    .orderBy(asc(messageFeedback.createdAt));

  const initialFeedbackByMessageId: Record<string, { value: "up" | "down"; comment: string | null }> = {};
  for (const row of feedbackRows) {
    if (!row.assistantMessageId) continue;
    if (row.feedback !== "up" && row.feedback !== "down") continue;
    initialFeedbackByMessageId[String(row.assistantMessageId)] = {
      value: row.feedback,
      comment: row.comment ?? null,
    };
  }

  const prefs = await getUserPreferences(userId);

  return (
    <ChatInterface
      key={`${convo.id}:${convo.generationStatus}`}
      conversationId={convo.id}
      initialGenerationStatus={convo.generationStatus}
      resumeStreamEnabled={isChatStreamResumeConfigured()}
      initialMessages={initialMessages}
      initialMessageVersions={initialMessageVersions}
      initialAssistantVersions={initialAssistantVersions}
      initialFeedbackByMessageId={initialFeedbackByMessageId}
      initialResponseStyle={
        convo.responseStyle ? coerceResponseStyle(convo.responseStyle) : null
      }
      initialDefaultResponseStyle={prefs.defaultResponseStyle}
      initialOnboardingStatus={prefs.onboardingStatus}
      // False only after a withdrawal. Guests have no consent to give.
      initialSensitiveDataConsent={isGuestId(userId) || !!prefs.sensitiveDataConsent}
    />
  );
}
