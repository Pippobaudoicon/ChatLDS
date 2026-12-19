import { deleteOldEvents } from "@/lib/auth/events";

export const runtime = "nodejs";

// Daily (vercel.json): the sign-in log keeps 90 days, the security one 180.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  return Response.json(await deleteOldEvents(), { headers: { "Cache-Control": "private, no-store" } });
}
