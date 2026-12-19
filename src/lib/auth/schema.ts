import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Better Auth's four tables (better-auth/db getSchema). User ids are text: people who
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
