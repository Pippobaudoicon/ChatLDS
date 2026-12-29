/**
 * The admin MCP's way in (chatlds-admin, server to server): /api/admin-service/<action> with
 * `Authorization: Bearer $ADMIN_SERVICE_TOKEN`. Only the actions below, the same as the admin
 * endpoints do. Each call is a row in auth_events by the MCP itself (ACTOR), never by a person:
 * `x-admin-on-behalf-of` (free text, say which AI client) is only written down with it.
 * No TOTP here: the token stands in for it, so it lives only in the env of the two servers, and
 * never on Production until the owner decides. And nothing here may lead to a session, a password
 * or the admin role: with that role the token's holder could impersonate anyone. Giving it, taking
 * it from an admin, or signing an admin out is for the admin app, with a code.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { resetUsage, resetUsageInput, userLimits, usersNearLimit } from "@/lib/billing/limits";
import { listPlanLimits, pathWithChange, planLimitsInput, savePlanLimits } from "@/lib/billing/plan-limits";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import { deleteUser, revokeSession } from "./admin";
import { endClerkAccess, setClerkBan } from "./clerk-bridge";
import { firstThisMinute, logEvent, type SaveEvent } from "./events";
import { isAdmin } from "./role";
import { getAuth } from "./server";

type Ctx = Awaited<ReturnType<typeof getAuth>["$context"]>;
type Action = {
  method: "GET" | "POST";
  type: string; // in auth_events, as for the same action through /api/auth/admin/*
  input: z.ZodObject;
  // `input` has passed `input` above.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run: (ctx: Ctx, input: any) => Promise<unknown>;
  logsChange?: boolean; // what it changed goes in the log too
};

const ACTOR = { actorType: "mcp", actorLabel: "MCP (AI)" };

const userId = z.object({ userId: z.string() });

async function existing(ctx: Ctx, id: string) {
  const user = await ctx.internalAdapter.findUserById(id);
  if (!user) throw new APIError("NOT_FOUND", { code: "USER_NOT_FOUND", message: "User not found" });
  return user;
}

async function notAnAdmin(ctx: Ctx, id: string) {
  const user = (await ctx.internalAdapter.findUserById(id)) as { role?: string | null } | null;
  if (isAdmin(user?.role)) throw new APIError("BAD_REQUEST", { code: "CANNOT_REVOKE_ADMIN", message: "Sign an admin out in the admin app" });
}

// What Better Auth's admin plugin does for the same endpoints, plus what server.ts adds (Clerk).
const ACTIONS: Record<string, Action> = {
  "ban-user": {
    method: "POST",
    type: "admin-ban",
    input: userId.extend({ banReason: z.string().optional(), banExpiresIn: z.number().positive().optional() }),
    run: async (ctx, { userId, banReason, banExpiresIn }: { userId: string; banReason?: string; banExpiresIn?: number }) => {
      const { role } = (await existing(ctx, userId)) as { role?: string | null };
      if (isAdmin(role)) throw new APIError("BAD_REQUEST", { code: "CANNOT_BAN_ADMIN", message: "Remove their admin role first" });
      const user = await ctx.internalAdapter.updateUser(userId, {
        banned: true,
        banReason: banReason || "No reason",
        banExpires: banExpiresIn ? new Date(Date.now() + banExpiresIn * 1000) : null,
        updatedAt: new Date(),
      });
      await ctx.internalAdapter.deleteUserSessions(userId);
      await setClerkBan(userId, true);
      return { user };
    },
  },
  "unban-user": {
    method: "POST",
    type: "admin-unban",
    input: userId,
    run: async (ctx, { userId }: { userId: string }) => {
      await existing(ctx, userId);
      const user = await ctx.internalAdapter.updateUser(userId, { banned: false, banExpires: null, banReason: null, updatedAt: new Date() });
      await setClerkBan(userId, false);
      return { user };
    },
  },
  "revoke-user-sessions": {
    method: "POST",
    type: "admin-revoke-sessions",
    input: userId,
    run: async (ctx, { userId }: { userId: string }) => {
      await notAnAdmin(ctx, userId);
      await ctx.internalAdapter.deleteUserSessions(userId);
      await endClerkAccess(userId);
      return { success: true };
    },
  },
  "set-role": {
    method: "POST",
    type: "admin-set-role",
    input: userId.extend({ role: z.literal("user") }),
    run: async (ctx, { userId, role }: { userId: string; role: string }) => {
      const user = (await existing(ctx, userId)) as { role?: string | null };
      if (isAdmin(user.role)) throw new APIError("BAD_REQUEST", { code: "CANNOT_DEMOTE_ADMIN", message: "Remove their admin role in the admin app" });
      return { user: await ctx.internalAdapter.updateUser(userId, { role }) };
    },
  },
  "delete-user": {
    method: "POST",
    type: "admin-delete-user",
    input: userId,
    run: (ctx, { userId }: { userId: string }) => deleteUser(ctx, null, userId),
  },
  "revoke-session": {
    method: "POST",
    type: "admin-revoke-sessions",
    input: userId.extend({ sessionId: z.string() }),
    run: async (ctx, { userId, sessionId }: { userId: string; sessionId: string }) => {
      await notAnAdmin(ctx, userId);
      return revokeSession(ctx, userId, sessionId);
    },
  },
  "user-limits": {
    method: "GET",
    type: "admin-read-limits",
    input: userId,
    run: async (ctx, { userId }: { userId: string }) => userLimits(await existing(ctx, userId)),
  },
  "users-near-limit": {
    method: "GET",
    type: "admin-read-limits",
    input: z.object({ percent: z.coerce.number().int().min(1).max(100).default(80) }),
    run: async (_, { percent }: { percent: number }) => ({ users: await usersNearLimit(percent) }),
  },
  "plan-limits": {
    method: "GET",
    type: "admin-read-limits",
    input: z.object({}),
    run: listPlanLimits,
  },
  "save-plan-limits": {
    method: "POST",
    type: "admin-save-plan-limits",
    input: planLimitsInput,
    run: (_, input: z.infer<typeof planLimitsInput>) => savePlanLimits(input),
    logsChange: true,
  },
  "reset-usage": {
    method: "POST",
    type: "admin-reset-usage",
    input: resetUsageInput,
    run: async (ctx, input: z.infer<typeof resetUsageInput>) => {
      await existing(ctx, input.userId);
      return resetUsage(input);
    },
    logsChange: true,
  },
};

const sha = (value: string) => createHash("sha256").update(value).digest();
const refuse = (status: number, code: string, message: string) => Response.json({ code, message }, { status });

export async function adminService(req: Request, name: string, auth = getAuth(), save?: SaveEvent): Promise<Response> {
  const secret = process.env.ADMIN_SERVICE_TOKEN;
  if (!secret) return refuse(503, "SERVICE_DISABLED", "Not enabled on this deployment");
  const given = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
  if (!timingSafeEqual(sha(given), sha(secret))) {
    if (await firstThisMinute("admin-service-log", req.headers)) {
      await logEvent(req.headers, { type: "admin-service", outcome: "blocked", reason: "UNAUTHORIZED", path: "/api/admin-service" }, save);
    }
    return refuse(401, "UNAUTHORIZED", "Wrong token");
  }
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (!action) return refuse(404, "NOT_FOUND", "No such action");
  if (req.method !== action.method) return refuse(405, "METHOD_NOT_ALLOWED", `Use ${action.method}`);
  const limit = await getSlidingWindowRateLimit("admin-service", 60, "1 m")?.limit("token");
  if (limit && !limit.success) return refuse(429, "TOO_MANY_REQUESTS", "Try again in a minute");

  const ctx = await auth.$context;
  let path = new URL(req.url).pathname;
  // x-admin-actor: its old name.
  const onBehalfOf = (req.headers.get("x-admin-on-behalf-of") ?? req.headers.get("x-admin-actor"))?.trim().slice(0, 200) || null;
  const raw = action.method === "GET" ? Object.fromEntries(new URL(req.url).searchParams) : await req.json().catch(() => null);
  const input = action.input.safeParse(raw);
  const targetUserId = input.success && typeof input.data.userId === "string" ? input.data.userId : null;
  const log = (outcome: string, reason?: string) =>
    logEvent(req.headers, { type: action.type, outcome, reason, targetUserId, path, onBehalfOf, ...ACTOR }, save);

  if (!input.success) {
    await log("failed", "INVALID_REQUEST");
    return refuse(400, "INVALID_REQUEST", z.prettifyError(input.error));
  }
  try {
    const result = await action.run(ctx, input.data);
    if (action.logsChange) path = pathWithChange(path, result);
    await log("ok");
    return Response.json(result);
  } catch (err) {
    if (!(err instanceof APIError)) {
      await log("failed", "INTERNAL_ERROR");
      throw err;
    }
    const code = (err.body?.code as string | undefined) ?? String(err.statusCode);
    await log("failed", code);
    return refuse(err.statusCode, code, err.body?.message ?? code);
  }
}
