/**
 * Our own Sentinel: checks on sign-up and sign-in, each verdict a row in `security_events`
 * (outcome allowed = only logged, challenged, blocked; the reason says which check).
 * - Wrong passwords, in 15 minutes: from 3 on an account each try waits (challenged); from 5 on
 *   it from one address, that address is refused there (blocked), and from 30 on any accounts it
 *   is refused everywhere. Never the account for everybody: a stranger could keep its owner out.
 * - Wrong emailed codes: from 20 on an account, no code is sent or taken for it until 6 hours
 *   after the first (blocked). Its password and Google still work. Counted for any address, with an
 *   account or not, so the answer doesn't tell which.
 * - Emails over the hourly limit of an address: the usual answer, and the last code stays valid.
 * - Disposable email domains: refused at sign-up (disposable-domains.ts).
 * - Breached passwords: a new one found by Have I Been Pwned is refused.
 * - Impossible travel: a sign-in from another country than the last one within an hour is logged.
 * - Bots: Vercel BotID on the website's forms (botCheck, called by the auth route).
 * Counters live in Upstash; without Redis (next dev, tests without it) they are skipped.
 * No check makes a sign-in fail because Redis, the log or an outside service fails.
 */
import { createHash } from "node:crypto";
import type { BetterAuthPlugin, HookEndpointContext } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { isPasswordCompromised } from "better-auth/plugins";
import { checkBotId } from "botid/server";
import { getRedis, hasRedisConfig } from "@/lib/rag/cache";
import { BOT_CHECKED } from "./bot-paths";
import { CLIENT_IP_HEADER, network } from "./client-ip";
import { canEmail } from "./email";
import { isDisposable } from "./disposable-domains";
import { firstThisMinute, logEvent, type SaveEvent } from "./events";

const KEY = "rag:sentinel:";
export const WRONG = { challenge: 3, block: 5, blockAddress: 30, seconds: 15 * 60, waitMs: 2000, codes: 20, codeSeconds: 6 * 60 * 60 };
const TRAVEL_SECONDS = 60 * 60;
// Where Better Auth hands out a session after the person proved who they are.
const SIGN_IN = ["/sign-in/email", "/sign-in/email-otp", "/sign-in/social", "/callback/:id"];
// Where a new password is set, and what events.ts calls it.
const NEW_PASSWORD: Record<string, string> = {
  "/sign-up/email": "sign-up",
  "/email-otp/verify-email": "verify-email",
  "/change-password": "change-password",
  "/email-otp/reset-password": "reset-password",
};

// Where a code is asked for and where it is given, and what the log calls it.
const ASKS_CODE: Record<string, string> = {
  "/email-otp/send-verification-otp": "email-code",
  "/email-otp/request-password-reset": "email-code",
};
const GIVES_CODE: Record<string, string> = {
  "/sign-in/email-otp": "sign-in",
  "/email-otp/verify-email": "verify-email",
  "/email-otp/reset-password": "reset-password",
};
// All alike: with an account the third wrong try uses the code up, without one there is no code.
const WRONG_CODE = ["INVALID_OTP", "OTP_EXPIRED", "TOO_MANY_ATTEMPTS"];

const fine = (what: string) => (err: unknown) => {
  console.error("[auth] sentinel skipped", what, (err as Error).message);
  return null;
};

/** An outside service's answer, or null if it fails or takes over 3 seconds. */
function answerOf<T>(service: string, asked: Promise<T>) {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no answer in 3 seconds")), 3000);
  });
  return Promise.race([asked, late])
    .finally(() => clearTimeout(timer))
    .catch(fine(service));
}

// Hashed: Upstash repeats the command in its error texts, which are logged.
const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

/** The account's wrong tries: a Redis hash with one count per address, and `all`. */
const accountKey = (email: string) => `${KEY}wrong:account:${hash(email.toLowerCase())}`;

const codesKey = (email: string) => `${KEY}wrong:codes:${hash(email.toLowerCase())}`;

function triesOf(ctx: HookEndpointContext) {
  const { email } = (ctx.body ?? {}) as { email?: unknown };
  const ip = (ctx.headers ?? ctx.request?.headers)?.get(CLIENT_IP_HEADER)?.split(",")[0].trim();
  if (typeof email !== "string" || !ip || !hasRedisConfig()) return null;
  const from = hash(network(ip));
  return { email, from, account: accountKey(email), address: `${KEY}wrong:address:${from}` };
}

const userIdOf = async (ctx: HookEndpointContext, email: string) =>
  (await ctx.context.internalAdapter.findUserByEmail(email.toLowerCase()).catch(() => null))?.user.id;

export const sentinelPlugin = (save?: SaveEvent) =>
  ({
    id: "chatlds-sentinel",
    hooks: {
      before: [
        {
          matcher: (ctx) => (ctx.path ?? "") in { ...ASKS_CODE, ...GIVES_CODE },
          handler: createAuthMiddleware(async (ctx) => {
            const { email } = (ctx.body ?? {}) as { email?: unknown };
            if (typeof email !== "string" || !hasRedisConfig()) return;
            const wrong = await getRedis().get<number>(codesKey(email)).catch(fine("wrong codes"));
            if (Number(wrong) >= WRONG.codes) {
              const headers = ctx.headers ?? ctx.request?.headers;
              if (headers && (await firstThisMinute("code-log", headers))) {
                await logEvent(
                  headers,
                  {
                    type: ASKS_CODE[ctx.path] ?? GIVES_CODE[ctx.path],
                    outcome: "blocked",
                    reason: "WRONG_CODES",
                    userId: await userIdOf(ctx, email),
                    path: ctx.path,
                  },
                  save
                );
              }
              throw new APIError("TOO_MANY_REQUESTS", {
                code: "CODE_ATTEMPTS",
                message: "Too many wrong codes. Try again in 6 hours. If you have signed in with a password or Google before, you still can.",
              });
            }
            if (ctx.path in ASKS_CODE && !(await canEmail(email.toLowerCase()))) return ctx.json({ success: true });
          }),
        },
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
          matcher: (ctx) => (ctx.path ?? "") in NEW_PASSWORD,
          handler: createAuthMiddleware(async (ctx) => {
            const body = (ctx.body ?? {}) as { email?: unknown; password?: unknown; newPassword?: unknown };
            const password = body.newPassword ?? body.password;
            // Of another length Better Auth refuses it, and says why.
            if (typeof password !== "string" || password.length < 8 || password.length > 128) return;
            // Only the first 5 characters of its SHA-1 leave.
            if (!(await answerOf("Have I Been Pwned", isPasswordCompromised(password)))) return;
            const userId =
              typeof body.email === "string"
                ? await userIdOf(ctx, body.email)
                : (await getSessionFromCtx(ctx, { disableRefresh: true }))?.user.id;
            await logEvent(
              ctx.headers ?? ctx.request?.headers,
              { type: NEW_PASSWORD[ctx.path], outcome: "blocked", reason: "PASSWORD_COMPROMISED", userId, path: ctx.path },
              save
            );
            throw new APIError("BAD_REQUEST", {
              code: "PASSWORD_COMPROMISED",
              message: "This password has appeared in a data breach. Choose a different one.",
            });
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const tries = triesOf(ctx);
            if (!tries) return;
            const { email, from, account, address } = tries;
            const counts = await getRedis()
              .pipeline()
              .hmget<Record<string, number | null>>(account, from, "all")
              .get<number>(address)
              .exec()
              .catch(fine("wrong passwords"));
            const [onAccount, fromAddress] = counts ?? [];
            const blocked = Number(onAccount?.[from]) >= WRONG.block || Number(fromAddress) >= WRONG.blockAddress;
            if (!blocked && !(Number(onAccount?.all) >= WRONG.challenge)) return;
            await logEvent(
              ctx.headers ?? ctx.request?.headers,
              {
                type: "sign-in",
                outcome: blocked ? "blocked" : "challenged",
                reason: "WRONG_PASSWORDS",
                userId: await userIdOf(ctx, email),
                path: ctx.path,
              },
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
          matcher: (ctx) => (ctx.path ?? "") in GIVES_CODE,
          handler: createAuthMiddleware(async (ctx) => {
            const { returned } = ctx.context;
            const { email } = (ctx.body ?? {}) as { email?: unknown };
            if (typeof email !== "string" || !hasRedisConfig()) return;
            if (!isAPIError(returned) || !WRONG_CODE.includes(String(returned.body?.code))) return;
            const key = codesKey(email);
            // NX: 6 hours from the first.
            await getRedis().pipeline().incr(key).expire(key, WRONG.codeSeconds, "NX").exec().catch(fine("wrong codes"));
          }),
        },
        {
          matcher: (ctx) => ["/sign-in/email", "/sign-in/email-otp", "/email-otp/reset-password"].includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const { returned } = ctx.context;
            const tries = triesOf(ctx);
            if (!tries) return;
            const { from, account, address } = tries;
            const redis = getRedis();
            if (!isAPIError(returned)) {
              // It was them. A new password starts again everywhere; signing in only here, or it
              // would give a guesser elsewhere five more tries.
              const clearing = ctx.path === "/email-otp/reset-password" ? redis.del(account) : redis.hdel(account, from, "all");
              await clearing.catch(fine("wrong passwords"));
            } else if (returned.body?.code === "INVALID_EMAIL_OR_PASSWORD") {
              // NX: 15 minutes from the first, so later tries (a stranger's too) don't prolong it.
              await redis
                .pipeline()
                .hincrby(account, from, 1)
                .hincrby(account, "all", 1)
                .expire(account, WRONG.seconds, "NX")
                .incr(address)
                .expire(address, WRONG.seconds, "NX")
                .exec()
                .catch(fine("wrong passwords"));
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
 * BotID on the website's sign-up, sign-in and emailed-code requests: a bot is only logged, or
 * refused where BOTID_MODE is `enforce`, on production only (never on dev.chatlds.it or previews;
 * next dev always says human). The answer to send, or null to go on.
 * It runs before any rate limit, so it writes one row a minute per address.
 * A request without the browser's proof is only logged: its script may be blocked by an extension
 * or a school's filter, or Vercel be down (instrumentation-client.ts sends it anyway).
 * ponytail: so a script that leaves out the proof or the Origin (the apps send none and can't solve
 * it) isn't stopped here, only by the rate limits; a visible challenge for those is the upgrade.
 */
export async function botCheck(
  req: Request,
  verdict = askVercel,
  enforce = process.env.BOTID_MODE === "enforce" && process.env.VERCEL_ENV === "production",
  save?: SaveEvent
): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/auth/, "");
  const type = BOT_CHECKED[path];
  if (req.method !== "POST" || !type || req.headers.get("origin") !== url.origin) return null;
  const log = async (outcome: string, reason: string) => {
    if (await firstThisMinute("bot-log", req.headers)) await logEvent(req.headers, { type, outcome, reason, path }, save);
  };
  if (!req.headers.get("x-is-human")) {
    await log("allowed", "BOT_NOT_CHECKED");
    return null;
  }
  const result = await answerOf("BotID", verdict());
  if (!result?.isBot) return null;
  await log(enforce ? "blocked" : "allowed", "BOT");
  if (!enforce) return null;
  return Response.json(
    { code: "BOT_DETECTED", message: "We couldn't verify this browser. Reload the page and try again." },
    { status: 403 }
  );
}
