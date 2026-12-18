import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/lib/auth/server";

export const runtime = "nodejs";

// Better Auth's standard endpoints: the website and the app sign in here.
export const { GET, POST } = toNextJsHandler((req: Request) => getAuth().handler(req));
