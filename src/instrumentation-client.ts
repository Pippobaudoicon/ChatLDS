import { initBotId } from "botid/client/core";
import { BOT_CHECKED } from "@/lib/auth/bot-paths";

// Vercel BotID: an invisible check on the sign-in forms. The browser solves it and sends the
// answer with these requests; sentinel.ts asks Vercel what it was.
initBotId({
  protect: Object.keys(BOT_CHECKED).map((path) => ({ path: `/api/auth${path}`, method: "POST" })),
});
