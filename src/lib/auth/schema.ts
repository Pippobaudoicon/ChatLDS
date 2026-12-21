import { bigserial, boolean, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Better Auth's five tables (better-auth/db getSchema), then our log of what happens there. User ids are text: people who
// came from Clerk keep their `user_…` id, which every other table stores as
// `clerk_user_id`.
const at = (name: string) => timestamp(name, { withTimezone: true });

// Dev only (Better Auth Infrastructure): the column is in the schema, so queried, only where
// the key is set. Hand-written migration 0016: applied on dev, not yet on production.
const trackActivity = !!process.env.BETTER_AUTH_API_KEY;

export const authUsers = pgTable("auth_users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
  // Admin plugin: "user" or "admin". Only scripts/db/make-admin.ts and other admins set it.
  role: text("role").notNull().default("user"),
  banned: boolean("banned").notNull().default(false),
  banReason: text("ban_reason"),
  banExpires: at("ban_expires"),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  // ponytail: the cast keeps the table typed; nothing in our code reads this column.
  ...((trackActivity ? { lastActiveAt: at("last_active_at") } : {}) as {
    lastActiveAt: ReturnType<typeof at>;
  }),
});

const userId = () =>
  text("user_id")
    .notNull()
    .references(() => authUsers.id, { onDelete: "cascade" });

// One row per signed-in browser or phone.
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    token: text("token").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    // The admin signed in as this user.
    impersonatedBy: text("impersonated_by"),
    // When this session last gave a TOTP or backup code: good for 12 hours (admin.ts).
    twoFactorAt: at("two_factor_at"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [index("auth_sessions_user_idx").on(table.userId)]
);

// Ways to sign in: "credential" (password hash) or "google".
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    providerId: text("provider_id").notNull(),
    accountId: text("account_id").notNull(),
    password: text("password"),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [index("auth_accounts_user_idx").on(table.userId)]
);

// Short-lived: hashed email codes, OAuth state, billing handoff links.
export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: at("expires_at").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [index("auth_verifications_identifier_idx").on(table.identifier)]
);

// The TOTP secret and backup codes, encrypted with BETTER_AUTH_SECRET.
export const authTwoFactors = pgTable(
  "auth_two_factors",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    // False until the first code from the app is right.
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: at("locked_until"),
  },
  (table) => [index("auth_two_factors_user_idx").on(table.userId)]
);

const eventColumns = () => ({
  id: bigserial("id", { mode: "number" }).primaryKey(),
  createdAt: at("created_at").notNull().defaultNow(),
  type: text("type").notNull(), // sign-in, sign-out, admin-ban, ...: TYPES in events.ts
  outcome: text("outcome").notNull(), // ok | allowed (Sentinel only noted it) | challenged | failed | blocked
  reason: text("reason"), // the error code when not ok
  targetUserId: text("target_user_id"), // admin actions: on whom
  ip: text("ip"),
  country: text("country"), // IT
  city: text("city"),
  userAgent: text("user_agent"),
  path: text("path"), // Better Auth's, without /api/auth
  // Null = a person (user_id). "mcp" = the admin MCP, an AI: no user_id (admin-service.ts).
  actorType: text("actor_type"),
  actorLabel: text("actor_label"), // MCP (AI)
  onBehalfOf: text("on_behalf_of"), // what the MCP's client says of itself: never verified
});

// Written only by events.ts, which also deletes the old rows. Everything, for 90 days; goes
// with the account.
export const authEvents = pgTable(
  "auth_events",
  { ...eventColumns(), userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }) },
  (table) => [
    index("auth_events_created_idx").on(table.createdAt),
    index("auth_events_user_idx").on(table.userId, table.createdAt),
  ]
);

// What was refused or challenged, for 180 days. Outlives the account, without its id.
export const securityEvents = pgTable(
  "security_events",
  { ...eventColumns(), userId: text("user_id").references(() => authUsers.id, { onDelete: "set null" }) },
  (table) => [
    index("security_events_created_idx").on(table.createdAt),
    index("security_events_user_idx").on(table.userId, table.createdAt),
  ]
);
