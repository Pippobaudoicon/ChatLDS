import { isNull } from "drizzle-orm";
import { date, index, pgTable, primaryKey, serial, text, integer, timestamp, jsonb, uuid, uniqueIndex, boolean } from "drizzle-orm/pg-core";
import type { StudyWeek } from "@/lib/study-weeks";
import type {
  AssistantVersion,
  ChatGenerationStatus,
  LessonLanguage,
  ScriptureHelps,
  MessageDetails,
  SharedMessage,
  SourceChunk,
  SourceType,
} from "@/lib/types";

// One conversation per user topic — owns all messages
export const conversations = pgTable(
  "rag_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // Clerk userId as ownership key — no shared DB with hymns/
    clerkUserId: text("clerk_user_id").notNull(),
    title: text("title"), // null until first message auto-titles it
    language: text("language").notNull().default("ita"),
    // Per-conversation response-style override. NULL = inherit the user's
    // default from rag_user_settings (which itself falls back to "balanced").
    responseStyle: text("response_style"),
    sources: jsonb("sources")
      .$type<SourceType[]>()
      .notNull()
      .default(["scriptures", "conference", "handbook"]),
    // A generation is owned by the server once streaming starts. Keeping the
    // status on the conversation lets navigation detach from the HTTP response
    // without making the turn disappear from the UI.
    generationStatus: text("generation_status")
      .$type<ChatGenerationStatus>()
      .notNull()
      .default("idle"),
    activeTurnId: text("active_turn_id"),
    activeStreamId: text("active_stream_id"),
    generationStartedAt: timestamp("generation_started_at"),
    // Firebase installation ID of the Android device to tell when the running answer is ready. Set only
    // while streaming. Never sent to a client: see withoutNotifyToken().
    notifyToken: text("notify_token"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("rag_conversations_user_updated_idx").on(
      table.clerkUserId,
      table.updatedAt,
      table.id
    ),
  ]
);

// Full message history per conversation — enables multi-turn memory
export const messages = pgTable("rag_messages", {
  id: serial("id").primaryKey(),
  conversationId: uuid("conversation_id")
    .notNull()
    .references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // 'user' | 'assistant'
  content: text("content").notNull(),
  // Source chunks stored on assistant messages only
  sourcesJson: jsonb("sources_json").$type<SourceChunk[]>(),
  // Regenerated assistant alternatives (including current one) for branch switching
  versionsJson: jsonb("versions_json").$type<AssistantVersion[]>(),
  // Response details (tokens, latency, model, finish reason)
  detailsJson: jsonb("details_json").$type<MessageDetails>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => [
  index("rag_messages_conversation_created_idx").on(
    table.conversationId,
    table.createdAt
  ),
]);

// A chat its owner made public at /share/<token>: a copy of what the page shows, so later messages
// and edits stay private until the owner updates it. One for the whole chat (`up_to_message_id` null)
// and one for each answer it was shared up to; deleting the row, the answer or the chat closes the link.
export const sharedChats = pgTable(
  "rag_shared_chats",
  {
    token: text("token").primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    // Never "set null": the link would become the whole chat's.
    upToMessageId: integer("up_to_message_id")
      .unique()
      .references(() => messages.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    messages: jsonb("messages").$type<SharedMessage[]>().notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("rag_shared_chats_whole_chat_unique").on(t.conversationId).where(isNull(t.upToMessageId))]
);

// User feedback events for assistant answers (thumbs up/down)
export const messageFeedback = pgTable("rag_message_feedback", {
  id: serial("id").primaryKey(),
  conversationId: uuid("conversation_id")
    .notNull()
    .references(() => conversations.id, { onDelete: "cascade" }),
  assistantMessageId: integer("assistant_message_id").references(() => messages.id, {
    onDelete: "set null",
  }),
  clerkUserId: text("clerk_user_id").notNull(),
  clientMessageId: text("client_message_id"),
  feedback: text("feedback").notNull(), // 'up' | 'down'
  comment: text("comment"),
  question: text("question"),
  answerText: text("answer_text"),
  sourcesJson: jsonb("sources_json").$type<SourceChunk[]>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => [
  index("rag_feedback_conversation_user_idx").on(
    table.conversationId,
    table.clerkUserId,
    table.createdAt
  ),
  index("rag_feedback_assistant_user_idx").on(
    table.assistantMessageId,
    table.clerkUserId
  ),
]);

// Per-user preferences that persist across conversations. Kept separate from
// the memory-profile tables (which the profiler upserts) so a settings change
// can never be clobbered by background profiling.
export const userSettings = pgTable("rag_user_settings", {
  clerkUserId: text("clerk_user_id").primaryKey(),
  // The user's default response style; applied to new conversations and to any
  // conversation without an explicit override. Mirrors ResponseStyleId values.
  defaultResponseStyle: text("default_response_style").notNull().default("balanced"),
  // First-visit onboarding tour state, persisted per user so it is consistent
  // across devices. 'pending' | 'completed' | 'skipped'; once terminal it is
  // never reset to 'pending', so a returning user is not re-interrupted.
  onboardingStatus: text("onboarding_status").notNull().default("pending"),
  // Resume point while the tour is still 'pending'.
  onboardingStep: integer("onboarding_step").notNull().default(0),
  // Unused since 0.12.135; kept with their data (no migration).
  sensitiveDataConsentAt: timestamp("sensitive_data_consent_at"),
  sensitiveDataConsentVersion: text("sensitive_data_consent_version"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// Long-lived user profile distilled from conversations and feedback.
export const userMemoryProfiles = pgTable("rag_user_memory_profiles", {
  clerkUserId: text("clerk_user_id").primaryKey(),
  profileSummary: text("profile_summary").notNull().default(""),
  preferencesJson: jsonb("preferences_json").$type<string[]>().notNull().default([]),
  factsJson: jsonb("facts_json").$type<string[]>().notNull().default([]),
  feedbackPatternsJson: jsonb("feedback_patterns_json").$type<string[]>().notNull().default([]),
  lastConversationAt: timestamp("last_conversation_at"),
  lastProfiledAt: timestamp("last_profiled_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// Compact recent-conversations memory. Source text is intentionally omitted.
export const conversationMemories = pgTable(
  "rag_conversation_memories",
  {
    clerkUserId: text("clerk_user_id").primaryKey(),
    summary: text("summary").notNull().default(""),
    topicsJson: jsonb("topics_json").$type<string[]>().notNull().default([]),
    preferencesJson: jsonb("preferences_json").$type<string[]>().notNull().default([]),
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: timestamp("last_message_at"),
    summarizedAt: timestamp("summarized_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("rag_conversation_memories_user_updated_idx").on(
      table.clerkUserId,
      table.updatedAt
    ),
  ]
);

// Weekly/monthly rolling summaries derived from recent conversations.
export const userMemoryPeriods = pgTable(
  "rag_user_memory_periods",
  {
    id: serial("id").primaryKey(),
    clerkUserId: text("clerk_user_id").notNull(),
    cadence: text("cadence").notNull(), // 'weekly' | 'monthly'
    periodStart: timestamp("period_start").notNull(),
    periodEnd: timestamp("period_end").notNull(),
    summary: text("summary").notNull().default(""),
    conversationRefsJson: jsonb("conversation_refs_json").$type<string[]>().notNull().default([]),
    refreshedAt: timestamp("refreshed_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("rag_user_memory_periods_unique_idx").on(
      table.clerkUserId,
      table.cadence
    ),
    index("rag_user_memory_periods_user_cadence_idx").on(
      table.clerkUserId,
      table.cadence,
      table.periodStart
    ),
  ]
);

// One row per Google Play purchase token, written only by src/lib/billing/play.ts.
// The user is Pro through Play while any of their rows has entitled_until > now().
export const playSubscriptions = pgTable(
  "rag_play_subscriptions",
  {
    purchaseToken: text("purchase_token").primaryKey(),
    clerkUserId: text("clerk_user_id").notNull(),
    // sha256 hex of the owner's Clerk id: the app's obfuscatedAccountId.
    accountHash: text("account_hash").notNull(),
    productId: text("product_id").notNull(),
    basePlanId: text("base_plan_id"),
    state: text("state").notNull(), // Google's SUBSCRIPTION_STATE_*
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    entitledUntil: timestamp("entitled_until", { withTimezone: true }),
    autoRenewing: boolean("auto_renewing").notNull().default(false),
    acknowledged: boolean("acknowledged").notNull().default(false),
    // The newer token that took over (upgrade, resubscribe). Never entitled again.
    replacedBy: text("replaced_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("rag_play_subscriptions_user_idx").on(table.clerkUserId),
    index("rag_play_subscriptions_hash_idx").on(table.accountHash),
  ]
);

// One row per Stripe subscription (Pro bought on the website), written only by
// src/lib/billing/stripe.ts.
export const stripeSubscriptions = pgTable(
  "rag_stripe_subscriptions",
  {
    subscriptionId: text("subscription_id").primaryKey(),
    clerkUserId: text("clerk_user_id").notNull(),
    customerId: text("customer_id").notNull(),
    status: text("status").notNull(), // Stripe's: active, past_due, canceled, ...
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }).notNull(),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull(),
    // When Stripe was asked: an older answer never overwrites a newer one.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("rag_stripe_subscriptions_user_idx").on(table.clerkUserId)]
);

// Verse-level scripture text (lds-scraper `export-verses`, loaded by
// scripts/db/load-scripture-verses.ts). Read by get_verses / lookup_scripture_passage
// so a requested passage is quoted whole and numbered, never cut from a vector chunk.
export const scriptureBooks = pgTable("scripture_books", {
  bookId: text("book_id").primaryKey(), // url slug: "zech", "1-ne", "dc"
  volume: text("volume").notNull(), // ot | nt | bofm | dc-testament | pgp
  ord: integer("ord").notNull(),
  chapters: integer("chapters").notNull(),
});

// One row per book and language: a new language is new rows, never a new column.
// The parser reads every name, abbreviation and alias of every language here
// (src/lib/scripture/scripture_book_names.json is the bundled copy of these rows).
export const scriptureBookNames = pgTable(
  "scripture_book_names",
  {
    bookId: text("book_id")
      .notNull()
      .references(() => scriptureBooks.bookId, { onDelete: "cascade" }),
    language: text("language").notNull(), // eng | ita | ...
    name: text("name").notNull(), // "Zechariah" | "Zaccaria"
    abbreviations: jsonb("abbreviations").$type<string[]>().notNull().default([]), // "Zech."
    // Normalized lowercase forms the parser matches (name and abbreviations included).
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    // Aliases that are also common words ("at", "mosè"): matched only capitalized.
    strictAliases: jsonb("strict_aliases").$type<string[]>().notNull().default([]),
  },
  (table) => [
    primaryKey({ columns: [table.bookId, table.language] }),
    index("scripture_book_names_language_idx").on(table.language),
  ]
);

export const scriptureVerses = pgTable(
  "scripture_verses",
  {
    language: text("language").notNull(), // eng | ita
    bookId: text("book_id").notNull(),
    chapter: integer("chapter").notNull(),
    verse: integer("verse").notNull(),
    text: text("text").notNull(),
    // English (KJV/LDS) "slug:chapter:verse" this verse renders; "" when it has none.
    canonicalKey: text("canonical_key").notNull(),
    anchor: text("anchor").notNull(),
    url: text("url").notNull(),
    ref: text("ref").notNull(),
    // Canonical keys the verse's footnotes cite (scripture only, footnote order).
    crossRefs: jsonb("cross_refs").$type<string[]>().notNull().default([]),
  },
  (table) => [
    primaryKey({ columns: [table.language, table.bookId, table.chapter, table.verse] }),
    index("scripture_verses_canonical_idx").on(table.canonicalKey),
  ]
);

// The app's study reminder: one row per "Come, Follow Me" week, edited in the admin app.
export const studyWeeks = pgTable("study_weeks", {
  startDate: date("start_date").primaryKey(), // its Monday
  content: jsonb("content").$type<Omit<StudyWeek, "startDate">>().notNull(),
});

// What the owner changed or added in the admin app to the rules in src/lib/guardrails.
export const guardrails = pgTable("guardrails", {
  id: text("id").primaryKey(), // of a rule in the code, or of one the owner added
  title: text("title"), // null, as the text: the one in the code
  prompt: text("prompt"),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The numbers of each plan, changed in the admin app (src/lib/billing/plan-limits.ts).
export const planLimits = pgTable("plan_limits", {
  plan: text("plan").primaryKey(), // guest, free, pro
  chatRequests: integer("chat_requests").notNull(), // per 30 days, as the searches
  searchRequests: integer("search_requests").notNull(),
  maxSources: integer("max_sources"), // the most one answer may use; null for guests, who follow Free
});

// The "Come, Follow Me" lessons as the official manual prints them (src/lib/study-lessons-import.ts).
// Apart from study_weeks, which the admin app rewrites.
export const studyLessons = pgTable(
  "study_lessons",
  {
    startDate: date("start_date").notNull(), // its Monday
    language: text("language").$type<LessonLanguage>().notNull(),
    manual: text("manual").notNull(), // "Come, Follow Me—For Home and Church: New Testament 2027"
    title: text("title").notNull(), // "January 4–10: We Have Come to Worship Him"
    passage: text("passage").notNull(), // "Matthew 2; Luke 2", or "Christmas"
    url: text("url").notNull(),
    content: text("content").notNull(),
    helps: jsonb("helps").$type<ScriptureHelps>(), // null: the week has none (Easter, Christmas), or it could not be read
  },
  (table) => [primaryKey({ columns: [table.startDate, table.language] })]
);

export type Conversation = typeof conversations.$inferSelect;
export type NewConversation = typeof conversations.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type MessageFeedback = typeof messageFeedback.$inferSelect;
export type NewMessageFeedback = typeof messageFeedback.$inferInsert;
export type UserSettings = typeof userSettings.$inferSelect;
export type NewUserSettings = typeof userSettings.$inferInsert;
export type UserMemoryProfile = typeof userMemoryProfiles.$inferSelect;
export type NewUserMemoryProfile = typeof userMemoryProfiles.$inferInsert;
export type ConversationMemory = typeof conversationMemories.$inferSelect;
export type NewConversationMemory = typeof conversationMemories.$inferInsert;
export type UserMemoryPeriod = typeof userMemoryPeriods.$inferSelect;
export type NewUserMemoryPeriod = typeof userMemoryPeriods.$inferInsert;
export type PlaySubscription = typeof playSubscriptions.$inferSelect;
export type NewPlaySubscription = typeof playSubscriptions.$inferInsert;
export type StripeSubscription = typeof stripeSubscriptions.$inferSelect;
export type ScriptureBook = typeof scriptureBooks.$inferSelect;
export type ScriptureBookName = typeof scriptureBookNames.$inferSelect;
export type ScriptureVerse = typeof scriptureVerses.$inferSelect;
