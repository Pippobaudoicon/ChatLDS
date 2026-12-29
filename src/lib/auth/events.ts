/**
 * The sign-in log: every sign-in, sign-out, password, two-factor and admin action goes to
 * `auth_events` (90 days), and what was refused or challenged also to `security_events`
 * (180 days), with what Sentinel only noted (outcome allowed, sentinel.ts). It stays in our
 * database. Logging never makes a request fail, but for one event: entering as a user.
 */
import { lt } from "drizzle-orm";
import type { BetterAuthPlugin, HookEndpointContext } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { pathWithChange } from "@/lib/billing/plan-limits";
import { getDb } from "@/lib/db";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import { CLIENT_IP_HEADER, network } from "./client-ip";
import { isAdmin } from "./role";
import { authEvents, securityEvents } from "./schema";

const DAY = 24 * 60 * 60 * 1000;

export type AuthEvent = Omit<typeof authEvents.$inferInsert, "id" | "createdAt">;
export type SaveEvent = (event: AuthEvent) => Promise<unknown>;

async function saveEvent(event: AuthEvent) {
  const db = getDb();
  const all = db.insert(authEvents).values(event);
  if (event.outcome === "ok") return all;
  // A Sentinel finding that let the request through: the request itself is in auth_events.
  if (event.outcome === "allowed") return db.insert(securityEvents).values(event);
  return db.batch([all, db.insert(securityEvents).values(event)]);
}

function decodeCity(city: string) {
  try {
    return decodeURIComponent(city);
  } catch {
    return city;
  }
}

/** Where a request comes from. Vercel sets these headers; locally only the user agent is there. */
function origin(headers: Headers | undefined) {
  const city = headers?.get("x-vercel-ip-city");
  return {
    ip: headers?.get(CLIENT_IP_HEADER)?.split(",")[0].trim(),
    country: headers?.get("x-vercel-ip-country"),
    city: city && decodeCity(city),
    userAgent: headers?.get("user-agent")?.slice(0, 500),
  };
}

// Only the code: the error itself holds the IP address.
function notLogged(type: string, err: unknown) {
  const { cause = err } = err as Error;
  console.error("[auth] event not logged", type, (cause as { code?: string }).code ?? (cause as Error).name);
}

export async function logEvent(
  headers: Headers | undefined,
  event: Omit<AuthEvent, keyof ReturnType<typeof origin>>,
  save: SaveEvent = saveEvent
) {
  try {
    await save({ ...origin(headers), ...event });
  } catch (err) {
    notLogged(event.type, err);
  }
}

const IMPERSONATE = "/admin/impersonate-user";

/** Written before the session of \"enter as user\" is made: if it can't be, none is. */
export async function logImpersonation(
  headers: Headers | undefined,
  userId: string,
  targetUserId: string,
  save: SaveEvent = saveEvent
) {
  const type = "admin-impersonate";
  try {
    await save({ ...origin(headers), type, outcome: "ok", userId, targetUserId, path: IMPERSONATE });
  } catch (err) {
    notLogged(type, err);
    throw new APIError("SERVICE_UNAVAILABLE", { code: "EVENT_NOT_LOGGED", message: "Not done: it could not be logged. Try again." });
  }
}

// What is logged, by endpoint. NO_PATH is startSession(), which has no path: the Clerk bridge
// and billing links.
const NO_PATH = "/"; // what Better Auth calls it inside a hook
// Anyone may ask for this email: it is logged only when an admin does (a button in the admin app).
const RESET_EMAIL = "/email-otp/request-password-reset";
const TYPES: Record<string, string> = {
  "/sign-up/email": "sign-up",
  "/sign-in/email": "sign-in",
  "/sign-in/email-otp": "sign-in",
  "/sign-in/social": "sign-in",
  "/callback/:id": "sign-in",
  [NO_PATH]: "sign-in",
  "/sign-out": "sign-out",
  "/email-otp/verify-email": "verify-email",
  "/email-otp/reset-password": "reset-password",
  [RESET_EMAIL]: "admin-reset-password",
  "/change-password": "change-password",
  "/revoke-session": "revoke-sessions",
  "/revoke-sessions": "revoke-sessions",
  "/revoke-other-sessions": "revoke-sessions",
  "/two-factor/enable": "two-factor-enable",
  "/two-factor/disable": "two-factor-disable",
  "/two-factor/generate-backup-codes": "two-factor-backup-codes",
  "/two-factor/verify-totp": "two-factor",
  "/two-factor/verify-backup-code": "two-factor",
  "/admin/ban-user": "admin-ban",
  "/admin/unban-user": "admin-unban",
  "/admin/set-role": "admin-set-role",
  [IMPERSONATE]: "admin-impersonate",
  "/admin/stop-impersonating": "admin-stop-impersonating",
  "/admin/revoke-user-session": "admin-revoke-sessions",
  "/admin/revoke-user-sessions": "admin-revoke-sessions",
  "/admin/revoke-session": "admin-revoke-sessions",
  "/admin/delete-user": "admin-delete-user",
  "/admin/save-plan-limits": "admin-save-plan-limits",
  "/admin/reset-usage": "admin-reset-usage",
  "/admin/save-study-week": "admin-save-study-week",
  "/admin/send-news": "admin-send-news",
  "/admin/save-guardrail": "admin-save-guardrail",
  "/admin/enable-guardrail": "admin-enable-guardrail",
  "/admin/disable-guardrail": "admin-disable-guardrail",
  "/admin/restore-guardrail": "admin-restore-guardrail",
  "/admin/remove-guardrail": "admin-remove-guardrail",
};

/** The second step of a password sign-in has no session yet: the plugin's own cookie says who. */
async function secondStepUserId(ctx: HookEndpointContext) {
  const { name } = ctx.context.createAuthCookie("two_factor");
  const pending = await ctx.getSignedCookie?.(name, ctx.context.secret);
  return pending ? (await ctx.context.internalAdapter.findVerificationValue(pending))?.value : undefined;
}

// Whose session an admin or the app's sign-out ends: only its token is sent, and afterwards it is gone.
const endedSessionOf = new WeakMap<object, string>();

/** The event a finished request makes, if any. */
async function eventOf(ctx: HookEndpointContext) {
  const { returned, newSession, session, internalAdapter } = ctx.context;
  const path = ctx.path ?? NO_PATH;
  const type = TYPES[path];
  const body = (ctx.body ?? {}) as { email?: unknown; userId?: unknown; id?: unknown };
  const answer = returned as { twoFactorRedirect?: boolean; user?: { id: string }; id?: string } | undefined;
  const error = isAPIError(returned) && returned.statusCode >= 400 ? returned : null;
  // Without a session: Google's page was only asked for (the sign-in is the callback), or
  // another endpoint without a path.
  if ((path === "/sign-in/social" && !error) || path === NO_PATH) {
    if (!newSession) return null;
  }

  const isAdminAction = type.startsWith("admin-");
  let userId = (isAdminAction ? session : (newSession ?? session))?.user.id;
  if (path === "/sign-out") userId ??= endedSessionOf.get(ctx.context);
  if (!userId && typeof body.email === "string") {
    userId = (await internalAdapter.findUserByEmail(body.email.toLowerCase()))?.user.id;
  }

  if (!userId && type === "two-factor") userId = await secondStepUserId(ctx);

  let outcome = "ok";
  let reason: string | undefined;
  if (error) {
    outcome = error.statusCode === 403 || error.statusCode === 429 ? "blocked" : "failed";
    reason = error.body?.code ?? String(error.statusCode);
  } else if (answer?.twoFactorRedirect) {
    outcome = "challenged";
    reason = "TWO_FACTOR";
  } else if (path === "/callback/:id" && !newSession) {
    outcome = "failed";
    reason = "OAUTH";
  } else if (type === "sign-up" && answer?.user?.id !== userId) {
    // Better Auth answers a known email as if the account were new.
    outcome = "failed";
    reason = "EMAIL_EXISTS";
  }
  const targetUserId = !isAdminAction
    ? null
    : path === RESET_EMAIL && typeof body.email === "string"
      ? (await internalAdapter.findUserByEmail(body.email.toLowerCase()))?.user.id
      : typeof body.userId === "string"
        ? body.userId
        : endedSessionOf.get(ctx.context);
  // Which rule: a new one has its id only in the answer.
  const rule = path.endsWith("-guardrail") ? (body.id ?? answer?.id) : undefined;
  const where =
    typeof rule === "string"
      ? `${path}?id=${encodeURIComponent(rule.slice(0, 60))}`
      : !error && (path === "/admin/save-plan-limits" || path === "/admin/reset-usage")
        ? pathWithChange(path, returned)
        : path;
  return { type, outcome, reason, userId, targetUserId, path: path === NO_PATH ? null : where };
}

/** Goes after every plugin that can still refuse or hold back a sign-in. */
export const eventsPlugin = (save?: SaveEvent) =>
  ({
    id: "chatlds-events",
    hooks: {
      before: [
        {
          // Afterwards there is no session left to say who it was.
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            await getSessionFromCtx(ctx, { disableRefresh: true });
            // The app's token (`<session>.<signature>`): `bearer` turns it into the cookie only after this hook.
            const token = (ctx.headers ?? ctx.request?.headers)?.get("authorization")?.match(/^bearer ([^.]+)\./i)?.[1];
            const found = token && (await ctx.context.internalAdapter.findSession(token).catch(() => null));
            if (found) endedSessionOf.set(ctx.context, found.user.id);
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/admin/revoke-user-session",
          handler: createAuthMiddleware(async (ctx) => {
            const token = (ctx.body as { sessionToken?: unknown } | undefined)?.sessionToken;
            if (typeof token !== "string") return;
            const found = await ctx.context.internalAdapter.findSession(token).catch(() => null);
            if (found) endedSessionOf.set(ctx.context, found.user.id);
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => (ctx.path ?? NO_PATH) in TYPES,
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.path === RESET_EMAIL) {
              // It also puts the session in ctx.context, where eventOf() reads it.
              const asking = await getSessionFromCtx(ctx, { disableRefresh: true }).catch((err) => notLogged(ctx.path, err));
              if (!isAdmin((asking?.user as { role?: string | null } | undefined)?.role)) return;
            }
            const event = await eventOf(ctx).catch((err) => notLogged(ctx.path, err));
            // Already written, before the session was made (logImpersonation).
            if (ctx.path === IMPERSONATE && event?.outcome === "ok") return;
            if (event) await logEvent(ctx.headers ?? ctx.request?.headers, event, save);
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

/**
 * For rows anyone can cause without passing a rate limit: a flood of requests must not become a
 * flood of writes. Without Redis there is no telling, so false.
 */
export async function firstThisMinute(name: string, headers: Headers) {
  const from = network(headers.get(CLIENT_IP_HEADER)?.split(",")[0].trim() ?? "");
  const first = await getSlidingWindowRateLimit(name, 1, "1 m")?.limit(from).catch(() => null);
  return !!first?.success;
}

/** The endpoint at `path`, as Better Auth names it (`/callback/:id`), or "unknown". */
function endpointOf(path: string, api: object) {
  const routes = Object.values(api).map((endpoint: { path?: string }) => endpoint.path);
  return routes.find((route) => route && new RegExp(`^${route.replace(/:\w+/g, "[^/]+")}$`).test(path)) ?? "unknown";
}

/** The rate limiter answers before any hook runs, and before Better Auth looks for the endpoint. */
export async function logRateLimited(req: Request, api: object, save?: SaveEvent) {
  if (!(await firstThisMinute("auth-log", req.headers))) return;
  const path = endpointOf(new URL(req.url).pathname.replace(/^\/api\/auth/, ""), api);
  await logEvent(req.headers, { type: "rate-limit", outcome: "blocked", reason: "TOO_MANY_REQUESTS", path }, save);
}

/** Daily cron. */
export async function deleteOldEvents(db = getDb()) {
  const before = (days: number) => new Date(Date.now() - days * DAY);
  const [auth, security] = await db.batch([
    db.delete(authEvents).where(lt(authEvents.createdAt, before(90))),
    db.delete(securityEvents).where(lt(securityEvents.createdAt, before(180))),
  ]);
  return { authEvents: auth.rowCount, securityEvents: security.rowCount };
}
