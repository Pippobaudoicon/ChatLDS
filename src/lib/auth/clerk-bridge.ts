/**
 * Clerk → Better Auth, so nobody is signed out by the move. Everything that still
 * knows Clerk is here, in `clerkMiddleware` (proxy.ts) and in delete-account.ts.
 *
 * Delete this file, remember.ts and /api/auth/clerk 30 days after the cutover, once no
 * request arrives with a Clerk token.
 */
import { auth, clerkClient, type ClerkMiddlewareAuth, type User } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { REMEMBER_COOKIE, forgetRemembered, rememberedUserId } from "./remember";
import { authAccounts, authUsers } from "./schema";
import { startSession } from "./server";

/** The user of a Clerk cookie or bearer token (app versions and tabs opened before the move). */
export async function clerkUserId(): Promise<string | null> {
  return (await auth()).userId;
}

/** The rows that keep a Clerk user's id, and their Google and password sign-in. */
export function toAuthRows(user: User, passwordHash?: string) {
  const email = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId);
  if (!email) throw new Error(`Clerk user ${user.id} has no email`);
  const dates = { createdAt: new Date(user.createdAt), updatedAt: new Date(user.updatedAt) };
  return {
    user: {
      id: user.id,
      name: [user.firstName, user.lastName].filter(Boolean).join(" "),
      email: email.emailAddress.toLowerCase(),
      emailVerified: email.verification?.status === "verified",
      image: user.hasImage ? user.imageUrl : null,
      ...dates,
    },
    accounts: [
      ...user.externalAccounts
        .filter((a) => /^(oauth_)?google$/.test(a.provider))
        .map((a) => ({
          id: a.id,
          userId: user.id,
          providerId: "google",
          accountId: a.providerUserId,
          ...dates,
        })),
      ...(passwordHash
        ? [
            {
              id: `${user.id}:credential`,
              userId: user.id,
              providerId: "credential",
              accountId: user.id,
              password: passwordHash,
              ...dates,
            },
          ]
        : []),
    ],
  };
}

/** Stores them in one batch. Existing rows win, so it can run again. */
export async function saveAuthRows({ user, accounts }: ReturnType<typeof toAuthRows>) {
  const db = getDb();
  // Only the same id is skipped: the same email under another id must fail.
  const insertUser = db.insert(authUsers).values(user).onConflictDoNothing({ target: authUsers.id });
  if (accounts.length === 0) return void (await insertUser);
  await db.batch([insertUser, db.insert(authAccounts).values(accounts).onConflictDoNothing()]);
}

/** Someone the import missed (signed up after it, or a dev account) is brought over here. */
async function ensureUser(userId: string) {
  const [known] = await getDb()
    .select({ id: authUsers.id })
    .from(authUsers)
    .where(eq(authUsers.id, userId));
  if (!known) await saveAuthRows(toAuthRows(await (await clerkClient()).users.getUser(userId)));
}

/** Signs a Clerk user in here. Returns the response headers of startSession. */
export async function sessionForClerkUser(userId: string, headers: Headers) {
  await ensureUser(userId);
  return startSession(userId, headers);
}

/**
 * A browser with a Clerk session, or a "stay signed in" cookie from before the move,
 * gets our session cookie. Both old ones are then ended: left alive, they would sign
 * the browser back in after a sign-out. Null when there is nothing to swap.
 *
 * ponytail: the parameters after `clerkAuth` are there only for the test.
 */
export async function bridgeBrowser(
  req: NextRequest,
  clerkAuth: ClerkMiddlewareAuth,
  start = sessionForClerkUser,
  revoke = async (sessionId: string): Promise<unknown> =>
    (await clerkClient()).sessions.revokeSession(sessionId)
): Promise<string[] | null> {
  const remember = req.cookies.get(REMEMBER_COOKIE)?.value;
  try {
    const clerk = await clerkAuth();
    const userId = clerk.userId ?? (remember ? await rememberedUserId(remember) : null);
    if (!userId) return null;
    const cookies = (await start(userId, req.headers)).getSetCookie();
    const ended = await Promise.allSettled([
      remember && forgetRemembered(remember),
      clerk.sessionId && revoke(clerk.sessionId),
    ]);
    for (const r of ended) if (r.status === "rejected") console.error("[bridge] end failed", r.reason);
    return cookies;
  } catch (err) {
    // They keep using the Clerk session, and the next page load tries again.
    console.error("[bridge] failed", err);
    return null;
  }
}
