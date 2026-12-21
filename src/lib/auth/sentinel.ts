/**
 * Our own Sentinel: checks on sign-up and sign-in, each verdict a row in `security_events`
 * (outcome allowed = only logged, challenged, blocked; the reason says which check).
 * - Wrong passwords: from 3 in 15 minutes, per account or per IP, each try waits (challenged);
 *   from 5 the password sign-in is refused (blocked). An emailed code still works.
 * - Disposable email domains: refused at sign-up (disposable-domains.ts).
 * - Impossible travel: a sign-in from another country than the last one within an hour is logged.
 * - Bots: Vercel BotID on the website's forms (botCheck, called by the auth route).
 * - Breached passwords: Better Auth's haveIBeenPwned plugin (server.ts); events.ts logs it.
 * Counters live in Upstash; without Redis (next dev, tests without it) they are skipped.
 * No check makes a sign-in fail because Redis or the log fails.
 */
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { checkBotId } from "botid/server";
import { getRedis, hasRedisConfig } from "@/lib/rag/cache";
import { BOT_CHECKED } from "./bot-paths";
import { CLIENT_IP_HEADER } from "./client-ip";
import { isDisposable } from "./disposable-domains";
import { logEvent, type SaveEvent } from "./events";

const KEY = "rag:sentinel:";
export const WRONG = { challenge: 3, block: 5, seconds: 15 * 60, waitMs: 2000 };
const TRAVEL_SECONDS = 60 * 60;
// Where Better Auth hands out a session after the person proved who they are.
const SIGN_IN = ["/sign-in/email", "/sign-in/email-otp", "/sign-in/social", "/callback/:id"];

const fine = (what: string) => (err: unknown) => {
  console.error("[auth] sentinel skipped", what, (err as Error).message);
  return null;
};

function wrongKeys(email: unknown, headers: Headers | undefined) {
  const ip = headers?.get(CLIENT_IP_HEADER)?.split(",")[0].trim();
  return [
    typeof email === "string" && `${KEY}wrong:email:${email.toLowerCase()}`,
    ip && `${KEY}wrong:ip:${ip}`,
  ].filter((key): key is string => !!key);
}

export const sentinelPlugin = (save?: SaveEvent) =>
  ({
    id: "chatlds-sentinel",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/sign-up/email",
          handler: createAuthMiddleware(async (ctx) => {
            const { email } = (ctx.body ?? {}) as { email?: unknown };
            if (typeof email !== "string" || !isDisposable(email)) return;
            const headers = ctx.headers ?? ctx.request?.headers;
            await logEvent(headers, { type: "sign-up", outcome: "blocked", reason: "DISPOSABLE_EMAIL", path: ctx.path }, save);
            throw new APIError("BAD_REQUEST", { code: "DISPOSABLE_EMAIL", message: "Use a permanent email address" });
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const headers = ctx.headers ?? ctx.request?.headers;
            const { email } = (ctx.body ?? {}) as { email?: unknown };
            const keys = wrongKeys(email, headers);
            if (!keys.length || !hasRedisConfig()) return;
            const counts = (await getRedis().mget<(number | null)[]>(...keys).catch(fine("wrong passwords"))) ?? [];
            const wrong = Math.max(0, ...counts.map(Number));
            if (wrong < WRONG.challenge) return;
            const blocked = wrong >= WRONG.block;
            const user = typeof email === "string" ? await ctx.context.internalAdapter.findUserByEmail(email.toLowerCase()).catch(() => null) : null;
            await logEvent(
              headers,
              { type: "sign-in", outcome: blocked ? "blocked" : "challenged", reason: "WRONG_PASSWORDS", userId: user?.user.id, path: ctx.path },
              save
            );
            if (blocked) {
              throw new APIError("TOO_MANY_REQUESTS", {
                code: "PASSWORD_ATTEMPTS",
                message: "Too many wrong passwords. Sign in with an emailed code or try again in 15 minutes.",
              });
            }
            // ponytail: the challenge is a wait, which slows guessing without any client change;
            // a proof-of-work or a CAPTCHA if attacks keep going.
            await new Promise((resolve) => setTimeout(resolve, WRONG.waitMs));
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const { returned } = ctx.context;
            const keys = wrongKeys((ctx.body as { email?: unknown } | undefined)?.email, ctx.headers ?? ctx.request?.headers);
            if (!keys.length || !hasRedisConfig()) return;
            const redis = getRedis();
            if (!isAPIError(returned)) {
              // Right password: the account starts again; the address doesn't, it may be trying many.
              await redis.del(keys[0]).catch(fine("wrong passwords"));
            } else if (returned.body?.code === "INVALID_EMAIL_OR_PASSWORD") {
              const counting = redis.pipeline();
              for (const key of keys) counting.incr(key).expire(key, WRONG.seconds);
              await counting.exec().catch(fine("wrong passwords"));
            }
          }),
        },
        {
          matcher: (ctx) => SIGN_IN.includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const userId = ctx.context.newSession?.user.id;
            const headers = ctx.headers ?? ctx.request?.headers;
            const country = headers?.get("x-vercel-ip-country");
            if (!userId || !country || !hasRedisConfig()) return;
            const redis = getRedis();
            const key = `${KEY}country:${userId}`;
            const before = await redis.get<string>(key).catch(fine("travel"));
            await redis.set(key, country, { ex: TRAVEL_SECONDS }).catch(fine("travel"));
            if (before && before !== country) {
              await logEvent(
                headers,
                { type: "sign-in", outcome: "allowed", reason: `IMPOSSIBLE_TRAVEL:${before}`, userId, path: ctx.path },
                save
              );
            }
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

type Verdict = () => Promise<{ isBot: boolean }>;
// Basic is BotID's free level; Deep Analysis is paid and never asked for.
const askVercel: Verdict = () =>
  checkBotId({ advancedOptions: { checkLevel: "basic" }, developmentOptions: { bypass: "HUMAN" } });

/**
 * BotID on the website's sign-up, sign-in and emailed-code requests: refused on production, only
 * logged elsewhere (dev.chatlds.it, previews; next dev always says human). The answer to send, or
 * null to go on.
 * ponytail: the apps can't solve BotID's browser challenge, so only requests from our own pages
 * (same Origin) are checked and a script that sends none is not; app attestation (Play Integrity,
 * App Attest) is the upgrade.
 */
export async function botCheck(
  req: Request,
  verdict = askVercel,
  enforce = process.env.VERCEL_ENV === "production",
  save?: SaveEvent
): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/auth/, "");
  const type = BOT_CHECKED[path];
  if (req.method !== "POST" || !type || req.headers.get("origin") !== url.origin) return null;
  const result = await verdict().catch(fine("BotID"));
  if (!result?.isBot) return null;
  await logEvent(req.headers, { type, outcome: enforce ? "blocked" : "allowed", reason: "BOT", path }, save);
  if (!enforce) return null;
  return Response.json(
    { code: "BOT_DETECTED", message: "We couldn't verify this browser. Reload the page and try again." },
    { status: 403 }
  );
}
