import { getSessionCookie } from "better-auth/cookies";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { clerkUserId } from "./clerk-bridge";
import { COOKIE_PREFIX } from "./hosts";
import { getAuth } from "./server";

/** The session behind our own cookie or bearer token. No token: no database read. */
async function findSession(headers: Headers, auth = getAuth()) {
  const isBearer = headers.has("authorization");
  if (!isBearer && !getSessionCookie(headers, { cookiePrefix: COOKIE_PREFIX })) return null;
  return auth.api.getSession({
    headers,
    // A refresh moves the expiry in the database and must send the browser a new cookie,
    // which can't be done from here: the page asks /api/auth/get-session, which does
    // both. The app has only its token, so any request of its own refreshes it.
    query: { disableRefresh: !isBearer },
  });
}

export async function sessionUserId(headers: Headers, auth = getAuth()): Promise<string | null> {
  return (await findSession(headers, auth))?.user.id ?? null;
}

/** Whether this is an admin's "enter as user" session. */
export async function isImpersonated(headers: Headers, auth = getAuth()): Promise<boolean> {
  return !!(await findSession(headers, auth))?.session.impersonatedBy;
}

/** Who is calling: every API route and page asks this, nothing else. Guests are null. */
export async function getUserId(): Promise<string | null> {
  return (await sessionUserId(await headers())) ?? (await clerkUserId());
}

/** For pages: signed-out visitors go to sign in and come back to `path`. */
export async function requireUserId(path: string): Promise<string> {
  return (
    (await getUserId()) ?? redirect(`/sign-in?redirect_url=${encodeURIComponent(path)}`)
  );
}

/** To prefill the password form of someone signed in. */
export async function getUserEmail(): Promise<string | undefined> {
  return (await findSession(await headers()))?.user.email;
}
