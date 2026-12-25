import { toNextJsHandler } from "better-auth/next-js";
import { logRateLimited } from "@/lib/auth/events";
import { botCheck } from "@/lib/auth/sentinel";
import { getAuth } from "@/lib/auth/server";

export const runtime = "nodejs";

// Better Auth's standard endpoints: the website, the app and the admin app sign in here.
export const { GET, POST } = toNextJsHandler(async (req: Request) => {
  const bot = await botCheck(req);
  if (bot) return bot;
  const auth = getAuth();
  const res = await auth.handler(req);
  // Only the rate limiter sends this header; the other 429s are logged where they are refused.
  if (res.status === 429 && res.headers.has("x-retry-after")) await logRateLimited(req, auth.api);
  return res;
});
