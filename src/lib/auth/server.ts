/**
 * The Better Auth instance: the only place that configures it. Routes and pages never
 * import it, they ask user.ts who is calling, so sign-in can move to its own service
 * without touching them.
 */
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin, type HookEndpointContext } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { bearer, emailOTP } from "better-auth/plugins";
import { compare } from "bcryptjs";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import { adminPlugins } from "./admin";
import { endClerkAccess, setClerkBan } from "./clerk-bridge";
import { CLIENT_IP_HEADER } from "./client-ip";
import { canEmail, sendCode, sendExistingAccount } from "./email";
import { eventsPlugin, logImpersonation, type SaveEvent } from "./events";
import { ADMIN_ORIGIN, COOKIE_PREFIX } from "./hosts";
import { cutName, namePlugin } from "./name";
import { sentinelPlugin } from "./sentinel";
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
 * A new account starts when its email is confirmed: with the password sent with the code, and no
 * Google link or session from before. (Better Auth does this itself for a sign-in with a code, and
 * then there is no password.) Released apps send the code alone and keep the password of the
 * sign-up; if there was a second sign-up with another password, neither is kept, and they set one
 * with a reset.
 */
const VERIFY = "/email-otp/verify-email";
const RESET = "/email-otp/reset-password";
const asked = new WeakMap<Request, HookEndpointContext>();

/**
 * Runs once the code is accepted and before the account counts as confirmed: if it fails halfway, a
 * new code does it all again.
 */
async function startClean(userId: string, request: Request | undefined) {
  const ctx = request && asked.get(request);
  // No way here is without them. If one comes, better an error than an account left as it was.
  if (!ctx) throw new Error("A new account can only be confirmed by a request with a code");
  const { internalAdapter, password: passwords } = ctx.context;
  // A reset has already stored its own.
  const typed = ctx.path === VERIFY && ctx.body.password ? await passwords.hash(ctx.body.password) : null;
  // Read again: confirmed before, or meanwhile, it stays as it is.
  if ((await internalAdapter.findUserById(userId))?.emailVerified) return;
  for (const account of await internalAdapter.findAccounts(userId)) {
    if (typed || account.providerId !== "credential") await internalAdapter.deleteAccount(account.id);
  }
  if (typed) await internalAdapter.createAccount({ userId, providerId: "credential", accountId: userId, password: typed });
  await internalAdapter.deleteUserSessions(userId);
}

const confirmedPasswordPlugin = {
  id: "chatlds-confirmed-password",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === VERIFY || ctx.path === RESET,
        handler: createAuthMiddleware(async (ctx) => {
          const { password } = (ctx.body ?? {}) as { password?: unknown };
          if (ctx.path === VERIFY && password !== undefined) {
            if (typeof password !== "string" || password.length < 8) {
              throw new APIError("BAD_REQUEST", { code: "PASSWORD_TOO_SHORT", message: "Password too short" });
            }
            if (password.length > 128) throw new APIError("BAD_REQUEST", { code: "PASSWORD_TOO_LONG", message: "Password too long" });
          }
          if (ctx.request) asked.set(ctx.request, ctx);
        }),
      },
    ],
    after: [
      {
        matcher: (ctx) => ctx.path === "/sign-up/email",
        handler: createAuthMiddleware(async (ctx) => {
          if (isAPIError(ctx.context.returned)) return;
          const { email, password } = ctx.body as { email: string; password: string };
          const { internalAdapter, password: passwords } = ctx.context;
          const waiting = async () => {
            const found = await internalAdapter.findUserByEmail(email, { includeAccounts: true });
            if (!found || found.user.emailVerified) return;
            return found.accounts.find((account) => account.providerId === "credential");
          };
          const made = (ctx.context.returned as { user?: { id: string } } | undefined)?.user?.id;
          const stored = await waiting();
          if (!stored?.password || stored.userId === made) return;
          if (await passwords.verify({ hash: stored.password, password })) return;
          // Read again: confirmed or reset meanwhile, the password is its owner's.
          if ((await waiting())?.password === stored.password) await internalAdapter.deleteAccount(stored.id);
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

/**
 * Sign-up, and signing in before the email is confirmed, send a code too. Over the hourly limit of
 * an address none is made, so that the last one received still works (sentinel.ts does the same
 * where a code is asked for).
 */
function withinEmailLimit<T extends ReturnType<typeof emailOTP>>(codes: T) {
  const init: T["init"] = (ctx) => {
    const send = codes.init(ctx)?.options.emailVerification.sendVerificationEmail;
    if (!send) return;
    return {
      options: {
        emailVerification: {
          async sendVerificationEmail(data, request) {
            if (await canEmail(data.user.email)) await send(data, request);
          },
        },
      },
    };
  };
  return { ...codes, init };
}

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
        ...(process.env.VERCEL_ENV === "production" ? [] : ["chatlds-*-tommasos-projects-e3963150.vercel.app"]),
        ...(process.env.NODE_ENV === "production" ? [] : ["localhost:*"]),
      ],
      fallback: "https://chatlds.it",
    },
    // What neither the website nor the apps use: other ways to ask for or try a code, and reading the
    // tokens Google gave for an account.
    disabledPaths: [
      "/send-verification-email",
      "/forget-password/email-otp",
      "/email-otp/check-verification-otp",
      "/get-access-token",
      "/refresh-token",
      "/account-info",
    ],
    trustedOrigins: adminOrigin ? [adminOrigin] : [],
    // A long name from Google mustn't stop a sign-in.
    databaseHooks: {
      user: { create: { before: async (user) => ({ data: { ...user, name: user.name && cutName(user.name) } }) } },
      session: {
        create: {
          before: async (session, ctx) => {
            const { impersonatedBy } = session as { impersonatedBy?: string | null };
            if (ctx?.path !== "/admin/impersonate-user" || !impersonatedBy) return;
            await logImpersonation(ctx.headers ?? ctx.request?.headers, impersonatedBy, session.userId, saveEvent);
          },
        },
        update: {
          // Impersonated sessions keep their one-hour limit: the daily renewal below is not for them.
          before: async (data, ctx) => {
            const current = ctx?.context.session?.session;
            if (data.expiresAt && current?.impersonatedBy) return { data: { expiresAt: current.expiresAt } };
          },
        },
      },
    },
    // 90 days, pushed forward once a day while in use: active users stay signed in.
    session: { expiresIn: 90 * DAY, updateAge: DAY },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }, request) => {
        await startClean(user.id, request);
        await endOldAccess(user.id);
      },
      onExistingUserSignUp: ({ user }, request) =>
        sendExistingAccount(user.email, request?.headers),
      // The answer to a known email, equal to a new account's: the admin plugin gives those a role.
      customSyntheticUser: ({ coreFields, id }) => ({ ...coreFields, role: "user", id }),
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
      beforeEmailVerification: (user, request) => startClean(user.id, request),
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
      // Sign-ups, each an email to a new address: a room full of people on one Wi-Fi, a few tries each.
      customRules: { "/get-session": false, "/sign-out": false, "/sign-up/email": { window: 60 * 60, max: 60 } },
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
    // The same header for Better Auth's rate limit and session ip_address.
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
      withinEmailLimit(
        emailOTP({
          expiresIn: 10 * 60,
          storeOTP: "hashed",
          // Accounts are made by the sign-up form or Google, not by asking for a code.
          disableSignUp: true,
          overrideDefaultEmailVerification: true,
          sendVerificationOTP: ({ email, otp, type }, ctx) =>
            sendCode(email, otp, type, ctx?.headers ?? ctx?.request?.headers),
        })
      ),
      confirmedPasswordPlugin,
      namePlugin,
      startSessionPlugin,
      ...adminPlugins(saveEvent),
      // The app's token is the `set-auth-token` response header: signed, so a leaked
      // sessions table opens nothing. After twoFactor, which takes back the session of a
      // password sign-in that still needs a code.
      bearer({ requireSignature: true }),
      ...(adminOrigin ? [dropHostCookiePlugin] : []),
      sentinelPlugin(saveEvent),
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
