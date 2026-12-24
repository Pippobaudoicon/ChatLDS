/**
 * Clerk → Better Auth, so nobody is signed out by the move. Everything that still
 * knows Clerk is here, in `clerkMiddleware` (proxy.ts) and in delete-account.ts.
 *
 * It closes by itself on CLERK_BRIDGE_UNTIL (an ISO date, 30 days after the cutover;
 * unset = open). Then delete: this file, remember.ts, /api/auth/clerk, the clerkUserId()
 * fallback in user.ts, onPasswordReset and the Clerk half of hooks in server.ts, clerkMiddleware in proxy.ts, the
 * Clerk call in delete-account.ts, scripts/db/import-clerk-users.ts and @clerk/nextjs.
 */
import { auth, clerkClient, type ClerkMiddlewareAuth, type User } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { getRedis } from "@/lib/rag/cache";
import { cutName } from "./name";
import {
  REMEMBER_COOKIE,
  forgetAllRemembered,
  forgetRemembered,
  rememberedUserId,
} from "./remember";
import { authAccounts, authUsers } from "./schema";
import { startSession } from "./server";

const ORIGINS = [
  "https://chatlds.it",
  "https://dev.chatlds.it",
  ...(process.env.NODE_ENV === "production" ? [] : ["http://localhost:3000"]),
];

function bridgeClosed() {
  const until = process.env.CLERK_BRIDGE_UNTIL;
  return !!until && Date.now() >= Date.parse(until);
}

/** The user of a Clerk cookie or bearer token (app versions and tabs opened before the move). */
export async function clerkUserId(
  clerkAuth: () => Promise<{ userId: string | null; sessionClaims: { azp?: string } | null }> = auth
): Promise<string | null> {
  if (bridgeClosed()) return null;
  const { userId, sessionClaims } = await clerkAuth();
  // The site the token was made for. Not clerkMiddleware's `authorizedParties`: that also
  // refuses tokens without `azp`, and the app's have none (it sends no Origin).
  const azp = sessionClaims?.azp;
  return azp && !ORIGINS.includes(azp) ? null : userId;
}

/**
 * For a password reset and "sign out other devices": ends the user's Clerk sessions and
 * "stay signed in" cookies, which would let a browser back in. Our own part is already done
 * by then, so a failure is logged, not thrown.
 */
export async function endClerkAccess(userId: string) {
  // Only people who come from Clerk have such an id.
  if (bridgeClosed() || !userId.startsWith("user_")) return;
  const endSessions = async () => {
    const { sessions } = await clerkClient();
    const { data } = await sessions.getSessionList({ userId, status: "active", limit: 500 });
    await Promise.all(data.map((session) => sessions.revokeSession(session.id)));
  };
  for (const r of await Promise.allSettled([endSessions(), forgetAllRemembered(userId)])) {
    if (r.status === "rejected") console.error("[bridge] ending Clerk access failed", userId, r.reason);
  }
}

/**
 * An admin's ban, or its end, in Clerk too: our own only stops our sessions, and the iPhone app
 * and older Android ones still sign in there. A failure is logged: the ban here holds.
 */
export async function setClerkBan(userId: string, banned: boolean) {
  if (bridgeClosed() || !userId.startsWith("user_")) return;
  try {
    const { users } = await clerkClient();
    await (banned ? users.banUser(userId) : users.unbanUser(userId));
  } catch (err) {
    console.error(`[bridge] ${banned ? "ban" : "unban"} failed in Clerk, do it there by hand`, userId, err);
  }
}

/** The rows that keep a Clerk user's id, and their Google and password sign-in. */
export function toAuthRows(user: User, passwordHash?: string) {
  const email = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId);
  if (!email) throw new Error(`Clerk user ${user.id} has no email`);
  const dates = { createdAt: new Date(user.createdAt), updatedAt: new Date(user.updatedAt) };
  return {
    user: {
      id: user.id,
      name: cutName([user.firstName, user.lastName].filter(Boolean).join(" ")),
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
export async function saveAuthRows({ user, accounts }: ReturnType<typeof toAuthRows>): Promise<void> {
  const db = getDb();
  // Only the same id is skipped: the same email under another id must fail.
  const insertUser = db.insert(authUsers).values(user).onConflictDoNothing({ target: authUsers.id });
  if (accounts.length === 0) return void (await insertUser);
  await db.batch([insertUser, db.insert(authAccounts).values(accounts).onConflictDoNothing()]);
}

/** saveAuthRows() skips a known id, so the only unique value left to clash is the email. */
export function isEmailTaken(err: unknown) {
  const cause = err instanceof Error && err.cause ? err.cause : err;
  return (cause as { code?: string } | null)?.code === "23505";
}

/**
 * Copies over someone the import missed (signed up after it, or a dev account). False when
 * it can't be done: they are banned, or their email already has another account here. That
 * is logged once and not tried again for a day, as every page load would ask.
 *
 * ponytail: the last two parameters are there only for the test.
 */
export async function bringOver(
  userId: string,
  load = async (): Promise<User> => (await clerkClient()).users.getUser(userId),
  save = saveAuthRows
): Promise<boolean> {
  const refused = `bridge-refused:${userId}`;
  if (await getRedis().get(refused)) return false;
  const user = await load();
  let reason = user.banned ? "banned in Clerk" : null;
  if (!reason) {
    try {
      await save(toAuthRows(user));
      return true;
    } catch (err) {
      if (!isEmailTaken(err)) throw err;
      reason = "email already used by another account";
    }
  }
  console.error(`[bridge] ${userId} not brought over: ${reason}`);
  await getRedis().set(refused, 1, { ex: 24 * 60 * 60 });
  return false;
}

/**
 * Signs a Clerk user in here. Returns the response headers of startSession, or null when
 * they can't have an account here (see bringOver).
 */
export async function sessionForClerkUser(userId: string, headers: Headers) {
  const [known] = await getDb()
    .select({ id: authUsers.id })
    .from(authUsers)
    .where(eq(authUsers.id, userId));
  return known || (await bringOver(userId)) ? startSession(userId, headers) : null;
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
  start: typeof sessionForClerkUser = sessionForClerkUser,
  revoke = async (sessionId: string): Promise<unknown> =>
    (await clerkClient()).sessions.revokeSession(sessionId)
): Promise<string[] | null> {
  if (bridgeClosed()) return null;
  const remember = req.cookies.get(REMEMBER_COOKIE)?.value;
  try {
    const clerkUser = await clerkUserId(clerkAuth);
    const userId = clerkUser ?? (remember ? await rememberedUserId(remember) : null);
    if (!userId) return null;
    const session = await start(userId, req.headers);
    if (!session) return null;
    const cookies = session.getSetCookie();
    const sessionId = clerkUser && (await clerkAuth()).sessionId;
    const ended = await Promise.allSettled([
      remember && forgetRemembered(remember),
      sessionId && revoke(sessionId),
    ]);
    for (const r of ended) if (r.status === "rejected") console.error("[bridge] end failed", r.reason);
    return cookies;
  } catch (err) {
    // They keep using the Clerk session, and the next page load tries again.
    console.error("[bridge] failed", err);
    return null;
  }
}
