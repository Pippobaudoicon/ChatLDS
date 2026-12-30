import { clerkMiddleware } from "@clerk/nextjs/server";
import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { bridgeBrowser, clerkUserId } from "@/lib/auth/clerk-bridge";
import {
  GUEST_COOKIE,
  claimGuestConversations,
  guestIdFromCookie,
} from "@/lib/auth/guest";
import { REMEMBER_COOKIE } from "@/lib/auth/remember";
import { COOKIE_PREFIX } from "@/lib/auth/hosts";
import { sessionUserId } from "@/lib/auth/user";

// Auth is checked where the data is (each page and route calls getViewer() or
// getUserId()), not here. The proxy hands signed-out visitors of the guest-capable
// routes a guest id (quota-limited, see entitlements), moves a guest's chats to the
// account they sign in to, and trades old Clerk sessions for ours.
const GUEST_PATHS = [
  "/chat",
  "/novita",
  "/api/chat",
  "/api/conversations",
  "/api/feedback",
  "/api/settings",
  "/api/billing/subscription",
];

function isGuestRoute(pathname: string) {
  return GUEST_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

const GUEST_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

// A full page load, not RSC/prefetch/fetch: the only time a session is looked up or
// swapped here, so API calls pay nothing.
function isPageLoad(req: NextRequest) {
  return (
    req.method === "GET" &&
    !req.nextUrl.pathname.startsWith("/api/") &&
    !!req.headers.get("accept")?.includes("text/html")
  );
}

// clerkMiddleware only so that Clerk tokens are still understood (clerk-bridge.ts).
export default clerkMiddleware(async (clerkAuth, req) => {
  const guestCookie = req.cookies.get(GUEST_COOKIE)?.value;
  const hasSession = !!getSessionCookie(req, { cookiePrefix: COOKIE_PREFIX });

  if (isPageLoad(req)) {
    if (hasSession) {
      const userId = await sessionUserId(req.headers).catch((err) => {
        console.error("[proxy] session lookup failed", err);
        return undefined;
      });
      if (userId === undefined || (userId && !guestCookie)) return;
      if (userId) {
        // Just signed in/up from a guest session: carry the guest's chats over.
        const res = NextResponse.next();
        const guestId = guestIdFromCookie(guestCookie);
        if (guestId) await claimGuestConversations(guestId, userId);
        res.cookies.delete(GUEST_COOKIE);
        return res;
      }
      // Expired or signed out from another device: a visitor like any other.
    }
    const sessionCookies = await bridgeBrowser(req, clerkAuth);
    if (sessionCookies) {
      const res = NextResponse.redirect(req.url);
      res.cookies.delete(REMEMBER_COOKIE);
      for (const cookie of sessionCookies) res.headers.append("set-cookie", cookie);
      return res;
    }
  } else if (hasSession) {
    return;
  }

  if (!isGuestRoute(req.nextUrl.pathname)) return;
  if (guestIdFromCookie(guestCookie) || req.headers.has("authorization")) return;
  if (await clerkUserId(clerkAuth)) return;
  const res = NextResponse.next();
  res.cookies.set(GUEST_COOKIE, crypto.randomUUID(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: GUEST_COOKIE_MAX_AGE_SECONDS,
  });
  return res;
});

export const config = {
  matcher: [
    // Skip Next.js internals, static files, .well-known and shared chats: those need no session,
    // and the Clerk bridge would put a shared chat's secret address in its redirects.
    "/((?!_next|\\.well-known/|share/|api/share/|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes
    "/(api(?!/share/)|trpc)(.*)",
  ],
};
