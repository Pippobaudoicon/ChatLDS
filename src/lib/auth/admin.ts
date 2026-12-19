/**
 * Who may use Better Auth's /admin/* endpoints (the chatlds-admin app calls them): role
 * `admin`, in a browser session that gave a TOTP code. Better Auth itself asks for the code
 * only after a password; Google, an emailed code and the Clerk bridge would go around it, so
 * the session remembers it (`twoFactorAt`) and the guard wants it there.
 */
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { admin, twoFactor } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { z } from "zod";
import { userLimits, usersNearLimit } from "@/lib/billing/limits";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import { logEvent, type SaveEvent } from "./events";

// No create, delete, update or set-password: deleting has to go through deleteAccount(),
// which cancels what they pay for and wipes their data.
const ac = createAccessControl({
  user: ["list", "get", "ban", "set-role", "impersonate"],
  session: ["list", "revoke"],
});

const VERIFY = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];
const isGuarded = (path = "") =>
  (path.startsWith("/admin/") && path !== "/admin/stop-impersonating") ||
  path.startsWith("/two-factor/");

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
            const { id, role, twoFactorEnabled } = session.user as typeof session.user & {
              role?: string | null;
              twoFactorEnabled?: boolean | null;
            };
            const refuse = async (status: "FORBIDDEN" | "TOO_MANY_REQUESTS", code: string, message: string) => {
              await logEvent(
                headers,
                { type: "admin-refused", outcome: "blocked", reason: code, userId: id, path: ctx.path },
                save
              );
              throw new APIError(status, { code, message });
            };

            if (verifies) {
              // With a session the plugin counts no wrong codes, so they could all be tried.
              const limit = await getSlidingWindowRateLimit("auth-totp", 5, "15 m")?.limit(id);
              if (limit && !limit.success) await refuse("TOO_MANY_REQUESTS", "TOO_MANY_ATTEMPTS", "Try again later");
              return;
            }
            // Others can't turn it on: the apps have no screen for the code.
            const isEnable = ctx.path === "/two-factor/enable";
            if ((isEnable || ctx.path.startsWith("/admin/")) && !role?.split(",").includes("admin")) {
              await refuse("FORBIDDEN", "ADMIN_ONLY", "Admins only");
            }
            if (isEnable && !twoFactorEnabled) return;
            if (!twoFactorEnabled) {
              await refuse("FORBIDDEN", "TWO_FACTOR_NOT_ENABLED", "Turn on two-factor sign-in first");
            }
            if (!(session.session as { twoFactorAt?: Date | null }).twoFactorAt) {
              await refuse("FORBIDDEN", "TWO_FACTOR_REQUIRED", "Enter a code from your authenticator app");
            }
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
