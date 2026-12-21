/**
 * The admin MCP's way in (chatlds-admin, server to server): /api/admin-service/<action> with
 * `Authorization: Bearer $ADMIN_SERVICE_TOKEN` and `x-admin-actor: <an admin's email>`. Only the
 * actions below, the same as the admin endpoints do, and each call is a row in auth_events with
 * who and whom. No TOTP here: the token stands in for it, so it lives only in the env of the two
 * servers, and never on Production until the owner decides. And nothing here may lead to a
 * session, a password or the admin role: with that role the token's holder could impersonate
 * anyone. set-role only takes it away; giving it is for the admin app, with a code.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { userLimits, usersNearLimit } from "@/lib/billing/limits";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";
import { deleteUser, revokeSession } from "./admin";
import { endClerkAccess, setClerkBan } from "./clerk-bridge";
import { logEvent, type SaveEvent } from "./events";
import { getAuth } from "./server";

type Ctx = Awaited<ReturnType<typeof getAuth>["$context"]>;
type Action = {
  method: "GET" | "POST";
  type: string; // in auth_events, as for the same action through /api/auth/admin/*
  input: z.ZodObject;
  // `input` has passed `input` above.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run: (ctx: Ctx, actorId: string, input: any) => Promise<unknown>;
};

const userId = z.object({ userId: z.string() });

async function existing(ctx: Ctx, id: string) {
  const user = await ctx.internalAdapter.findUserById(id);
  if (!user) throw new APIError("NOT_FOUND", { code: "USER_NOT_FOUND", message: "User not found" });
  return user;
}

// What Better Auth's admin plugin does for the same endpoints, plus what server.ts adds (Clerk).
const ACTIONS: Record<string, Action> = {
  "ban-user": {
    method: "POST",
    type: "admin-ban",
    input: userId.extend({ banReason: z.string().optional(), banExpiresIn: z.number().positive().optional() }),
    run: async (ctx, actorId, { userId, banReason, banExpiresIn }: { userId: string; banReason?: string; banExpiresIn?: number }) => {
      await existing(ctx, userId);
      if (userId === actorId) throw new APIError("BAD_REQUEST", { code: "YOU_CANNOT_BAN_YOURSELF", message: "You cannot ban yourself" });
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
    run: async (ctx, _, { userId }: { userId: string }) => {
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
    run: async (ctx, _, { userId }: { userId: string }) => {
      await ctx.internalAdapter.deleteUserSessions(userId);
      await endClerkAccess(userId);
      return { success: true };
    },
  },
  "set-role": {
    method: "POST",
    type: "admin-set-role",
    input: userId.extend({ role: z.literal("user") }),
    run: async (ctx, _, { userId, role }: { userId: string; role: string }) => {
      await existing(ctx, userId);
      return { user: await ctx.internalAdapter.updateUser(userId, { role }) };
    },
  },
  "delete-user": {
    method: "POST",
    type: "admin-delete-user",
    input: userId,
    run: (ctx, actorId, { userId }: { userId: string }) => deleteUser(ctx, actorId, userId),
  },
  "revoke-session": {
    method: "POST",
    type: "admin-revoke-sessions",
    input: userId.extend({ sessionId: z.string() }),
    run: (ctx, _, { userId, sessionId }: { userId: string; sessionId: string }) => revokeSession(ctx, userId, sessionId),
  },
  "user-limits": {
    method: "GET",
    type: "admin-read-limits",
    input: userId,
    run: async (ctx, _, { userId }: { userId: string }) => userLimits(await existing(ctx, userId)),
  },
  "users-near-limit": {
    method: "GET",
    type: "admin-read-limits",
    input: z.object({ percent: z.coerce.number().int().min(1).max(100).default(80) }),
    run: async (_, __, { percent }: { percent: number }) => ({ users: await usersNearLimit(percent) }),
  },
};

const sha = (value: string) => createHash("sha256").update(value).digest();
const refuse = (status: number, code: string, message: string) => Response.json({ code, message }, { status });

export async function adminService(req: Request, name: string, auth = getAuth(), save?: SaveEvent): Promise<Response> {
  const secret = process.env.ADMIN_SERVICE_TOKEN;
  if (!secret) return refuse(503, "SERVICE_DISABLED", "Not enabled on this deployment");
  const given = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
  if (!timingSafeEqual(sha(given), sha(secret))) return refuse(401, "UNAUTHORIZED", "Wrong token");
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (!action) return refuse(404, "NOT_FOUND", "No such action");
  if (req.method !== action.method) return refuse(405, "METHOD_NOT_ALLOWED", `Use ${action.method}`);
  const limit = await getSlidingWindowRateLimit("admin-service", 60, "1 m")?.limit("token");
  if (limit && !limit.success) return refuse(429, "TOO_MANY_REQUESTS", "Try again in a minute");

  const ctx = await auth.$context;
  const path = new URL(req.url).pathname;
  const email = req.headers.get("x-admin-actor")?.trim().toLowerCase() ?? "";
  const actor = email ? (await ctx.internalAdapter.findUserByEmail(email))?.user : null;
  const { role, banned, twoFactorEnabled } = (actor ?? {}) as {
    role?: string | null;
    banned?: boolean | null;
    twoFactorEnabled?: boolean | null;
  };
  const raw = action.method === "GET" ? Object.fromEntries(new URL(req.url).searchParams) : await req.json().catch(() => null);
  const input = action.input.safeParse(raw);
  const targetUserId = input.success && typeof input.data.userId === "string" ? input.data.userId : null;
  const log = (outcome: string, reason?: string) =>
    logEvent(req.headers, { type: action.type, outcome, reason, userId: actor?.id, targetUserId, path }, save);

  if (!actor || banned || !role?.split(",").includes("admin")) {
    await log("blocked", "ADMIN_ONLY");
    return refuse(403, "ADMIN_ONLY", "x-admin-actor must be the email of an admin");
  }
  if (!twoFactorEnabled) {
    await log("blocked", "TWO_FACTOR_NOT_ENABLED");
    return refuse(403, "TWO_FACTOR_NOT_ENABLED", "This admin has not turned on two-factor sign-in");
  }
  if (!input.success) {
    await log("failed", "INVALID_REQUEST");
    return refuse(400, "INVALID_REQUEST", z.prettifyError(input.error));
  }
  try {
    const result = await action.run(ctx, actor.id, input.data);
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
