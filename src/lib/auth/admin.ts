/**
 * Who may use Better Auth's /admin/* endpoints (the chatlds-admin app calls them): role
 * `admin`, in a browser session that gave a TOTP code. Better Auth itself asks for the code
 * only after a password; Google, an emailed code and the Clerk bridge would go around it, so
 * the session remembers when (`twoFactorAt`) and the guard wants it recent.
 */
import type { AuthContext, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { admin, twoFactor } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { z } from "zod";
import { resetUsage, resetUsageInput, userLimits, usersNearLimit } from "@/lib/billing/limits";
import { listPlanLimits, planLimitsInput, savePlanLimits } from "@/lib/billing/plan-limits";
import { votedAnswers } from "@/lib/chat/voted-answers";
import {
  dropGuardrail,
  guardrailId,
  guardrailInput,
  listGuardrails,
  saveGuardrail,
  switchGuardrail,
} from "@/lib/guardrails/active";
import { isPushConfigured } from "@/lib/push/fcm";
import { newsInput, sendNews } from "@/lib/push/news";
import { listStudyWeeks, saveStudyWeek, studyWeekInput } from "@/lib/study-weeks";
import { deleteAccount } from "./delete-account";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import { logEvent, type SaveEvent } from "./events";
import { isAdmin } from "./role";

// No create, update or set-password, nor the plugin's delete: /admin/delete-user goes through
// deleteAccount(), which cancels what they pay for and wipes their data.
const ac = createAccessControl({
  user: ["list", "get", "ban", "set-role", "impersonate"],
  session: ["list", "revoke"],
});

/** How long a code opens the admin endpoints, so a stolen cookie doesn't for 90 days. */
const CODE_LASTS_MS = 12 * 60 * 60 * 1000;

/** No date, a broken one or one in the future (but for a clock a minute off) is not recent. */
export function isRecent(at: Date | null | undefined) {
  const age = at ? Date.now() - new Date(at).getTime() : NaN;
  return age >= -60_000 && age <= CODE_LASTS_MS;
}

type Adapters = Pick<AuthContext, "internalAdapter"> & { adapter: Pick<AuthContext["adapter"], "findOne"> };

/** Same as the account page: paid plans cancelled first (or nothing happens), then everything. */
export async function deleteUser({ internalAdapter }: Adapters, adminId: string | null, userId: string) {
  if (userId === adminId) throw new APIError("BAD_REQUEST", { code: "CANNOT_DELETE_YOURSELF", message: "Delete your own account from its account page" });
  const user = (await internalAdapter.findUserById(userId)) as { role?: string | null } | null;
  if (!user) throw new APIError("NOT_FOUND", { code: "USER_NOT_FOUND", message: "User not found" });
  if (isAdmin(user.role)) throw new APIError("BAD_REQUEST", { code: "CANNOT_DELETE_ADMIN", message: "Remove their admin role first" });
  try {
    return { success: true, ...(await deleteAccount(userId)) };
  } catch (err) {
    console.error("[admin] user not deleted", userId, err);
    throw new APIError("BAD_GATEWAY", {
      code: "DELETE_FAILED",
      message: "Not deleted: a subscription could not be cancelled, or the database failed. Try again.",
    });
  }
}

/** One session, by the id the admin app reads (it can't read tokens). */
export async function revokeSession({ adapter, internalAdapter }: Adapters, userId: string, sessionId: string) {
  const session = await adapter.findOne<{ token: string }>({
    model: "session",
    where: [{ field: "id", value: sessionId }, { field: "userId", value: userId }],
  });
  if (!session) throw new APIError("NOT_FOUND", { code: "SESSION_NOT_FOUND", message: "Session not found" });
  await internalAdapter.deleteSession(session.token);
  return { success: true };
}

const VERIFY = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];
const isGuarded = (path = "") =>
  (path.startsWith("/admin/") && path !== "/admin/stop-impersonating") ||
  path.startsWith("/two-factor/");

/** What a button of the admin app does to one rule. */
const guardrailAction = <Path extends string>(path: Path, act: (id: string) => Promise<{ id: string }>) =>
  createAuthEndpoint(path, { method: "POST", body: guardrailId }, async (ctx) => ctx.json(await act(ctx.body.id)));

const adminGuard = (save?: SaveEvent) =>
  ({
    id: "chatlds-admin-guard",
    schema: {
      session: { fields: { twoFactorAt: { type: "date", required: false, input: false } } },
    },
    // Ours, next to the plugin's own: under /admin/, so behind the same guard.
    endpoints: {
      adminUserLimits: createAuthEndpoint(
        "/admin/user-limits",
        { method: "GET", query: z.object({ userId: z.string() }) },
        async (ctx) => {
          const user = await ctx.context.internalAdapter.findUserById(ctx.query.userId);
          if (!user) throw new APIError("NOT_FOUND", { code: "USER_NOT_FOUND", message: "User not found" });
          return ctx.json(await userLimits(user));
        }
      ),
      adminUsersNearLimit: createAuthEndpoint(
        "/admin/users-near-limit",
        { method: "GET", query: z.object({ percent: z.coerce.number().int().min(1).max(100).default(80) }) },
        async (ctx) => ctx.json({ users: await usersNearLimit(ctx.query.percent) })
      ),
      adminPlanLimits: createAuthEndpoint("/admin/plan-limits", { method: "GET" }, async (ctx) =>
        ctx.json(await listPlanLimits())
      ),
      adminSavePlanLimits: createAuthEndpoint(
        "/admin/save-plan-limits",
        { method: "POST", body: planLimitsInput },
        async (ctx) => ctx.json(await savePlanLimits(ctx.body))
      ),
      adminResetUsage: createAuthEndpoint(
        "/admin/reset-usage",
        { method: "POST", body: resetUsageInput },
        async (ctx) => {
          const user = await ctx.context.internalAdapter.findUserById(ctx.body.userId);
          if (!user) throw new APIError("NOT_FOUND", { code: "USER_NOT_FOUND", message: "User not found" });
          return ctx.json(await resetUsage(ctx.body));
        }
      ),
      // What people wrote: only here, behind the guard. Not for the admin service (MCP).
      adminVotedAnswers: createAuthEndpoint(
        "/admin/voted-answers",
        { method: "GET", query: z.object({ userId: z.string() }) },
        async (ctx) => ctx.json({ answers: await votedAnswers(ctx.query.userId) })
      ),
      adminDeleteUser: createAuthEndpoint(
        "/admin/delete-user",
        { method: "POST", body: z.object({ userId: z.string() }) },
        async (ctx) => {
          const admin = await getSessionFromCtx(ctx, { disableRefresh: true });
          return ctx.json(await deleteUser(ctx.context, admin!.user.id, ctx.body.userId));
        }
      ),
      adminRevokeSession: createAuthEndpoint(
        "/admin/revoke-session",
        { method: "POST", body: z.object({ userId: z.string(), sessionId: z.string() }) },
        async (ctx) => ctx.json(await revokeSession(ctx.context, ctx.body.userId, ctx.body.sessionId))
      ),
      adminStudyWeeks: createAuthEndpoint("/admin/study-weeks", { method: "GET" }, async (ctx) =>
        ctx.json({ weeks: await listStudyWeeks() })
      ),
      adminSaveStudyWeek: createAuthEndpoint(
        "/admin/save-study-week",
        { method: "POST", body: studyWeekInput },
        async (ctx) => {
          await saveStudyWeek(ctx.body);
          return ctx.json({ success: true });
        }
      ),
      adminSendNews: createAuthEndpoint(
        "/admin/send-news",
        { method: "POST", body: newsInput },
        async (ctx) => {
          if (!isPushConfigured()) throw new APIError("SERVICE_UNAVAILABLE", { code: "PUSH_NOT_CONFIGURED", message: "No Firebase key on this deployment" });
          return ctx.json(await sendNews(ctx.body));
        }
      ),
      adminGuardrails: createAuthEndpoint("/admin/guardrails", { method: "GET" }, async (ctx) =>
        ctx.json({ guardrails: await listGuardrails() })
      ),
      adminSaveGuardrail: createAuthEndpoint(
        "/admin/save-guardrail",
        { method: "POST", body: guardrailInput },
        async (ctx) => ctx.json(await saveGuardrail(ctx.body))
      ),
      adminEnableGuardrail: guardrailAction("/admin/enable-guardrail", (id) => switchGuardrail(id, true)),
      adminDisableGuardrail: guardrailAction("/admin/disable-guardrail", (id) => switchGuardrail(id, false)),
      adminRestoreGuardrail: guardrailAction("/admin/restore-guardrail", (id) => dropGuardrail(id, false)),
      adminRemoveGuardrail: guardrailAction("/admin/remove-guardrail", (id) => dropGuardrail(id, true)),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => isGuarded(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const headers = ctx.headers ?? ctx.request?.headers;
            // The bearer plugin swaps the session after this hook has looked at the cookie's.
            const session = headers?.has("authorization")
              ? null
              : await getSessionFromCtx(ctx, { disableRefresh: true });
            const verifies = VERIFY.includes(ctx.path);
            if (!session) {
              // The second step of a password sign-in: the plugin checks its own cookie.
              if (verifies && !headers?.has("authorization")) return;
              throw new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "Sign in first" });
            }
            const { id, role, banned, twoFactorEnabled } = session.user as typeof session.user & {
              role?: string | null;
              banned?: boolean | null;
              twoFactorEnabled?: boolean | null;
            };
            const refuse = async (status: "BAD_REQUEST" | "FORBIDDEN" | "TOO_MANY_REQUESTS", code: string, message: string) => {
              await logEvent(
                headers,
                { type: "admin-refused", outcome: "blocked", reason: code, userId: id, path: ctx.path },
                save
              );
              throw new APIError(status, { code, message });
            };

            // A ban ends the sessions; this is for one set by hand in the database.
            if (banned) await refuse("FORBIDDEN", "BANNED_USER", "This account is banned");
            if (verifies) {
              // With a session the plugin counts no wrong codes, so they could all be tried.
              const limit = await getSlidingWindowRateLimit("auth-totp", 5, "15 m")?.limit(id);
              // On production no code is taken uncounted. Upstash answers success when it times out.
              const uncounted = process.env.NODE_ENV === "production" && (!limit || limit.reason === "timeout");
              if (uncounted || (limit && !limit.success)) await refuse("TOO_MANY_REQUESTS", "TOO_MANY_ATTEMPTS", "Try again later");
              return;
            }
            // Others can't turn it on: the apps have no screen for the code.
            const isEnable = ctx.path === "/two-factor/enable";
            if ((isEnable || ctx.path.startsWith("/admin/")) && !isAdmin(role)) {
              await refuse("FORBIDDEN", "ADMIN_ONLY", "Admins only");
            }
            if (isEnable && !twoFactorEnabled) return;
            if (!twoFactorEnabled) {
              await refuse("FORBIDDEN", "TWO_FACTOR_NOT_ENABLED", "Turn on two-factor sign-in first");
            }
            const { twoFactorAt } = session.session as { twoFactorAt?: Date | null };
            if (!isRecent(twoFactorAt)) {
              await refuse("FORBIDDEN", "TWO_FACTOR_REQUIRED", "Enter a code from your authenticator app");
            }
            const body = (ctx.body ?? {}) as { userId?: unknown; role?: unknown };
            // The one asking is an admin and, keeping their own role, at least one is left.
            if (ctx.path === "/admin/set-role" && String(body.userId) === id && ![body.role].flat().includes("admin")) {
              await refuse("BAD_REQUEST", "CANNOT_DEMOTE_YOURSELF", "Another admin has to remove your admin role");
            }
            if (ctx.path === "/admin/ban-user") {
              const target = (await ctx.context.internalAdapter.findUserById(String(body.userId))) as { role?: string | null } | null;
              if (isAdmin(target?.role)) await refuse("BAD_REQUEST", "CANNOT_BAN_ADMIN", "Remove their admin role first");
            }
          }),
        },
        {
          // For the hook below: afterwards there is no session left to read.
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            await getSessionFromCtx(ctx, { disableRefresh: true });
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => VERIFY.includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const { returned, newSession, internalAdapter } = ctx.context;
            if (isAPIError(returned)) return;
            // The first code ever replaces the session, and the answer still names the old one.
            const token = newSession?.session.token ?? (returned as { token?: string } | undefined)?.token;
            if (token) await internalAdapter.updateSession(token, { twoFactorAt: new Date() });
          }),
        },
        {
          // A new password: every session of theirs gives a code again (a reset by email ends
          // them all). Signing out deletes the session, but as someone else it would leave the
          // admin's own behind.
          matcher: (ctx) => ctx.path === "/change-password" || ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            const { returned, session, adapter } = ctx.context;
            if (isAPIError(returned) || !session) return;
            const admin = (session.session as { impersonatedBy?: string | null }).impersonatedBy;
            const userId = ctx.path === "/sign-out" ? admin : session.user.id;
            if (!userId) return;
            await adapter.updateMany({
              model: "session",
              where: [{ field: "userId", value: userId }],
              update: { twoFactorAt: null },
            });
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

export const adminPlugins = (save?: SaveEvent) =>
  [
    admin({
      ac,
      roles: {
        admin: ac.newRole({
          user: ["list", "get", "ban", "set-role", "impersonate"],
          session: ["list", "revoke"],
        }),
        user: ac.newRole({ user: [], session: [] }),
      },
    }),
    // TOTP only: no codes by email, and turning it on or off takes the account's password.
    twoFactor({ issuer: "ChatLDS" }),
    adminGuard(save),
  ] as const;
