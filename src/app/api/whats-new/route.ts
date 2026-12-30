import { z } from "zod";
import { WHATS_NEW } from "@/lib/whats-new";

const language = z.enum(["eng", "ita", "spa"]).catch("eng"); // as /api/study-lessons

// Public (no auth): the apps' copy of /novita. All items: the app leaves out `on: "web"`.
export function GET(req: Request) {
  const lang = language.parse(new URL(req.url).searchParams.get("language"));
  const items = WHATS_NEW.map(({ id, date, on, web, app, ...text }) => ({ id, date, on, web, app, ...text[lang] }));
  return Response.json({ items }, { headers: { "Cache-Control": "public, max-age=300, s-maxage=300" } });
}
