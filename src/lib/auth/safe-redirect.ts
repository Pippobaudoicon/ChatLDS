import { ADMIN_ORIGIN } from "./hosts";

/** Where to go after signing in: a path of this site or the admin app, never another site. */
export function safeRedirect(value: string | string[] | undefined, adminOrigin = ADMIN_ORIGIN): string {
  if (typeof value !== "string") return "/chat";
  const base = "https://chatlds.invalid";
  const url = URL.canParse(value, base) ? new URL(value, base) : null;
  if (url && url.origin === adminOrigin) return url.href;
  // Resolved, some values become "//host", which is no path.
  if (url?.pathname.startsWith("//")) return "/chat";
  return url?.origin === base ? url.pathname + url.search + url.hash : "/chat";
}
