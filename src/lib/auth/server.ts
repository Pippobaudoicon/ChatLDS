/**
 * The Better Auth instance: the only place that configures it. Routes and pages never
 * import it, they ask user.ts who is calling, so sign-in can move to its own service
 * without touching them.
 */
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { dash, sentinel } from "@better-auth/infra";
import { bearer, emailOTP } from "better-auth/plugins";
import { compare } from "bcryptjs";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import { adminPlugins } from "./admin";
import { endClerkAccess, setClerkBan } from "./clerk-bridge";
import { CLIENT_IP_HEADER } from "./client-ip";
import { sendCode, sendExistingAccount } from "./email";
import { eventsPlugin, type SaveEvent } from "./events";
import { ADMIN_ORIGIN, COOKIE_PREFIX } from "./hosts";
import { authAccounts, authSessions, authTwoFactors, authUsers, authVerifications } from "./schema";

const DAY = 24 * 60 * 60;

/**
 * A session for someone already identified another way (Clerk during the move, a
 * billing link). Server only: it has no HTTP route.
 */
const startSessionPlugin = {
  id: "chatlds-start-session",
  endpoints: {
    startSession: createAuthEndpoint.serverOnly(
      { method: "POST", body: z.object({ userId: z.string() }) },
      async (ctx) => {
        const user = await ctx.context.internalAdapter.findUserById(ctx.body.userId);
        if (!user) throw new APIError("NOT_FOUND", { message: "User not found" });
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ ok: true });
      }
    ),
  },
} satisfies BetterAuthPlugin;

/**
 * Sessions from before the cookie was shared with the admin app have one for this host only.
 * Left there, it would hide the new one (the first of two equal names is read), so it goes
 * whenever the new one is set. Only after `bearer`, which takes the app's token from the last
 * cookie with this name: `hooks.after` would run before it.
 */
const dropHostCookiePlugin = {
  id: "chatlds-drop-host-cookie",
  hooks: {
    after: [
      {
        matcher: () => true,
        handler: createAuthMiddleware(async (ctx) => {
          const { name, attributes } = ctx.context.authCookies.sessionToken;
          const cookies = ctx.context.responseHeaders?.getSetCookie() ?? [];
          if (cookies.some((cookie) => cookie.startsWith(`${name}=`))) {
            ctx.setCookie(name, "", { ...attributes, domain: undefined, maxAge: 0 });
          }
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

// ponytail: parameters only so the test can use an in-memory database and a fake Clerk.
export function createAuth(
  database: BetterAuthOptions["database"],
  endOldAccess = endClerkAccess,
  saveEvent?: SaveEvent,
  adminOrigin = ADMIN_ORIGIN,
  banOldAccess = setClerkBan
) {
  const googleId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const googleSecret = process.env.GOOGLE_CLIENT_SECRET;

  return betterAuth({
    database,
    secret: process.env.BETTER_AUTH_SECRET,
    // Every host listed here may also send authenticated requests: only our own.
    baseURL: {
      allowedHosts: [
        "chatlds.it",
        "dev.chatlds.it",
        "chatlds-*-tommasos-projects-e3963150.vercel.app",
        ...(process.env.NODE_ENV === "production" ? [] : ["localhost:*"]),
      ],
      fallback: "https://chatlds.it",
    },
    trustedOrigins: adminOrigin ? [adminOrigin] : [],
    // 90 days, pushed forward once a day while in use: active users stay signed in.
    session: { expiresIn: 90 * DAY, updateAge: DAY },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: ({ user }) => endOldAccess(user.id),
      onExistingUserSignUp: ({ user }, request) =>
        sendExistingAccount(user.email, request?.headers),
      password: {
        hash: hashPassword,
        // Passwords brought over from Clerk are bcrypt.
        verify: ({ hash, password }) =>
          hash.startsWith("$2") ? compare(password, hash) : verifyPassword({ hash, password }),
      },
    },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        // What ends someone's access here also ends it for those still signed in through Clerk.
        if (isAPIError(ctx.context.returned)) return;
        const userId = (ctx.body as { userId?: string } | undefined)?.userId;
        if (ctx.path === "/revoke-other-sessions") {
          const session = await getSessionFromCtx(ctx, { disableRefresh: true });
          if (session) await endOldAccess(session.user.id);
        } else if (ctx.path === "/admin/revoke-user-sessions" && userId) {
          await endOldAccess(userId);
        } else if ((ctx.path === "/admin/ban-user" || ctx.path === "/admin/unban-user") && userId) {
          await banOldAccess(userId, ctx.path === "/admin/ban-user");
        }
      }),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
    },
    socialProviders:
      googleId && googleSecret
        ? { google: { clientId: googleId, clientSecret: googleSecret, prompt: "select_account" } }
        : undefined,
    rateLimit: {
      // Worthless to an attacker. The first is asked on every page load; the second must
      // work even without Redis.
      customRules: { "/get-session": false, "/sign-out": false },
      customStorage: {
        consume: async (key, { max, window }) => {
          const limiter = getSlidingWindowRateLimit("auth", max, `${window} s`);
          if (!limiter) {
            // Better Auth asks only in production, where nobody signs in unlimited.
            console.error("[auth] Redis is not configured: sign-in refused");
            return { allowed: false, retryAfter: window };
          }
          const result = await limiter.limit(key);
          if (result.success) return { allowed: true, retryAfter: null };
          return {
            allowed: false,
            retryAfter: Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)),
          };
        },
      },
    },
    // The same header for Better Auth's rate limit, session ip_address and the dashboard.
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // The default, said aloud: with the shared cookie it would be guessed per request, and a
      // page and an endpoint that guess differently would look for two different cookies.
      useSecureCookies: process.env.NODE_ENV === "production",
      // So the admin app, on another host of chatlds.it, gets the session too.
      crossSubDomainCookies: adminOrigin ? { enabled: true, domain: "chatlds.it" } : undefined,
    },
    plugins: [
      emailOTP({
        expiresIn: 10 * 60,
        storeOTP: "hashed",
        // Accounts are made by the sign-up form or Google, not by asking for a code.
        disableSignUp: true,
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: ({ email, otp, type }, ctx) =>
          sendCode(email, otp, type, ctx?.headers ?? ctx?.request?.headers),
      }),
      startSessionPlugin,
      ...adminPlugins(saveEvent),
      // The app's token is the `set-auth-token` response header: signed, so a leaked
      // sessions table opens nothing. After twoFactor, which takes back the session of a
      // password sign-in that still needs a code.
      bearer({ requireSignature: true }),
      ...(adminOrigin ? [dropHostCookiePlugin] : []),
      // Better Auth Infrastructure (dev only): dashboard + audit logs + activity tracking,
      // and security detections. Only where the key is set; production has none.
      // Detections just log, except repeated failed sign-ins, which get a proof-of-work
      // challenge (the client solves it) and then a block.
      ...(process.env.BETTER_AUTH_API_KEY
        ? [
            dash({ activityTracking: { enabled: true } }),
            sentinel({
              security: {
                credentialStuffing: { enabled: true, thresholds: { challenge: 3, block: 5 } },
                impossibleTravel: { enabled: true, action: "log" },
                botBlocking: { action: "log" },
                suspiciousIpBlocking: { action: "log" },
                compromisedPassword: { enabled: true, action: "log" },
                emailValidation: { enabled: true, action: "log" },
                staleUsers: { enabled: true, staleDays: 90, action: "log" },
              },
            }),
          ]
        : []),
      // Last: it logs how the others left the request.
      eventsPlugin(saveEvent),
    ],
  });
}

let instance: ReturnType<typeof createAuth> | null = null;

// Lazy like getDb(): `next build` runs without the secrets.
export function getAuth() {
  return (instance ??= createAuth(
    drizzleAdapter(getDb(), {
      provider: "pg",
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
        twoFactor: authTwoFactors,
      },
    })
  ));
}

/** The headers that sign `userId` in: `set-cookie` (web) and `set-auth-token` (app). */
export async function startSession(userId: string, headers: Headers, auth = getAuth()) {
  const result = await auth.api.startSession({ body: { userId }, headers, returnHeaders: true });
  return result.headers;
}
