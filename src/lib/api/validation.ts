import { z } from "zod";
import { DEFAULT_SOURCES, MAX_QUESTION_CHARS, SUPER_SOURCES } from "@/lib/types";
import type { LessonLanguage, SourceType, UiLanguage } from "@/lib/types";
import { RESPONSE_STYLE_IDS } from "@/lib/rag/system-prompt";
import type { ResponseStyleId } from "@/lib/rag/system-prompt";

const sourceValues = SUPER_SOURCES as [SourceType, ...SourceType[]];

const responseStyleValues = RESPONSE_STYLE_IDS as readonly [
  ResponseStyleId,
  ...ResponseStyleId[]
];
export const responseStyleSchema = z.enum(
  responseStyleValues
) satisfies z.ZodType<ResponseStyleId>;

export const uuidSchema = z.string().uuid();
export const sourceLanguageSchema = z.enum(["ita", "eng", "spa"]) satisfies z.ZodType<LessonLanguage>;
export const uiLanguageSchema = z.enum([
  "ita",
  "eng",
  "fra",
  "spa",
  "por",
  "deu",
]) satisfies z.ZodType<UiLanguage>;
export const sourceSchema = z.enum(sourceValues);

const sourcesSchema = z
  .array(sourceSchema)
  .min(1)
  .max(SUPER_SOURCES.length)
  .transform((sources) => [...new Set(sources)] as SourceType[]);

const sourceChunkSchema = z.object({
  // `id`, and `verse` without a `book`, are stored but outside the size total: capped here.
  // Longest real id: 214 characters.
  id: z.string().min(1).max(500),
  // Longest real chunk: Joseph Smith—History 1 as one exact-verse source, 36.5K characters.
  text: z.string().max(40_000),
  source: sourceSchema,
  score: z.number().finite(),
  language: sourceLanguageSchema,
  book: z.string().optional(),
  chapter: z.number().int().positive().optional(),
  verse: z.string().max(500).optional(),
  speaker: z.string().optional(),
  title: z.string().optional(),
  date: z.string().optional(),
  section: z.string().optional(),
  url: z.string().url().optional(),
});

export const chatRequestSchema = z.object({
  messages: z
    .array(z.any())
    .default([])
    .refine(
      (messages) => {
        // The question the chat route reads: the last message's first text part, or its content.
        const last = messages.at(-1);
        const text =
          last?.parts?.find?.((p: { type?: string } | null) => p?.type === "text")?.text ?? last?.content;
        return typeof text !== "string" || text.length <= MAX_QUESTION_CHARS;
      },
      { message: `Question is longer than ${MAX_QUESTION_CHARS} characters` }
    ),
  conversationId: uuidSchema.optional().nullable(),
  language: uiLanguageSchema.default("ita"),
  sources: sourcesSchema.default(DEFAULT_SOURCES),
  // Per-turn response style for this conversation. Omitted = leave the stored
  // conversation/user default unchanged.
  responseStyle: responseStyleSchema.optional(),
  topK: z.number().int().min(1).max(50).default(20),
  fixedChunks: z.array(sourceChunkSchema).max(120).optional(),
  regenerateQuestion: z.string().max(MAX_QUESTION_CHARS).optional(),
  trigger: z.string().max(100).optional(),
  messageId: z.union([z.string().max(100), z.number().int().positive()]).optional(),
  // How many versions of the answer to regenerate the page knows, to tell that it is behind.
  versionCount: z.number().int().positive().optional(),
  // Returned by POST /api/conversations when the first turn is persisted before
  // generation. The chat route verifies ownership, role, and content before use.
  persistedUserMessageId: z.number().int().positive().optional(),
});

export const createConversationSchema = z.object({
  language: uiLanguageSchema.default("ita"),
  sources: sourcesSchema.default(DEFAULT_SOURCES),
  responseStyle: responseStyleSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  initialMessage: z.string().trim().min(1).max(MAX_QUESTION_CHARS).optional(),
});

// POST and PUT /api/conversations/[id]/share — which version of each answer is on the owner's screen,
// by message id (or stream id): if it's there, every answer to publish must be in it. The text always
// comes from the database.
export const shareRequestSchema = z.object({
  versions: z.record(z.string(), z.number().int().min(0)).optional(),
});

// PATCH /api/conversations/[id] — rename and/or change the per-conversation
// response-style override. At least one field must be present.
export const updateConversationSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    responseStyle: responseStyleSchema.optional(),
  })
  .refine((data) => data.title !== undefined || data.responseStyle !== undefined, {
    message: "At least one of title or responseStyle is required",
  });

// PUT /api/settings — update the user's persistent preferences. Every field is
// optional; the route applies whichever are present. At least one is required.
export const userSettingsSchema = z
  .object({
    defaultResponseStyle: responseStyleSchema.optional(),
    onboardingStatus: z.enum(["pending", "completed", "skipped"]).optional(),
    onboardingStep: z.number().int().min(0).max(50).optional(),
    // Ignored. Released Android builds may still send it, so it must not be rejected.
    sensitiveDataConsent: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.defaultResponseStyle !== undefined ||
      data.onboardingStatus !== undefined ||
      data.onboardingStep !== undefined ||
      data.sensitiveDataConsent !== undefined,
    { message: "At least one settings field is required" }
  );

export const searchParamsSchema = z.object({
  q: z.string().trim().min(1),
  language: uiLanguageSchema.default("ita"),
  sources: sourcesSchema.default(DEFAULT_SOURCES),
  topK: z.coerce.number().int().min(1).max(20).default(20),
});

// POST /api/billing/play/verify
export const playVerifySchema = z.object({
  purchaseToken: z.string().min(1).max(2000),
});

// POST /api/chat/[id]/notify: a Firebase installation ID.
export const notifySchema = z.object({ token: z.string().min(1).max(4096) });

// POST /api/billing/stripe/checkout
export const stripeCheckoutSchema = z.object({ period: z.enum(["month", "year"]) });

export const feedbackRequestSchema = z.object({
  conversationId: uuidSchema,
  assistantMessageId: z.number().int().positive().nullable().optional(),
  clientMessageId: z.string().trim().min(1).max(200).nullable().optional(),
  feedback: z.enum(["up", "down"]),
  comment: z.string().trim().max(2000).nullable().optional(),
  question: z.string().trim().max(2000).nullable().optional(),
  answerText: z.string().trim().max(12000).nullable().optional(),
  // Older clients also send `sources`: not listed, so dropped, never refused.
});

export function badRequestFromZod(error: z.ZodError): Response {
  return Response.json(
    {
      error: "Bad Request",
      issues: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    },
    { status: 400 }
  );
}

export function parseSourcesParam(value: string | null): SourceType[] | undefined {
  if (!value) return undefined;
  return value.split(",").filter(Boolean) as SourceType[];
}
