import { toNextJsHandler } from "better-auth/next-js";
import { logRateLimited } from "@/lib/auth/events";
import { botCheck } from "@/lib/auth/sentinel";
import { getAuth } from "@/lib/auth/server";

export const runtime = "nodejs";

// Better Auth's standard endpoints: the website, the app and the admin app sign in here.
export const { GET, POST } = toNextJsHandler(async (req: Request) => {
  const bot = await botCheck(req);
  if (bot) return bot;
  const res = await getAuth().handler(req);
  if (res.status === 429) await logRateLimited(req);
  return res;
});
