/** A path of this site to go to after signing in, never another site. */
export function safeRedirect(value: string | string[] | undefined): string {
  if (typeof value !== "string") return "/chat";
  const base = "https://chatlds.invalid";
  const url = URL.canParse(value, base) ? new URL(value, base) : null;
  return url?.origin === base ? url.pathname + url.search + url.hash : "/chat";
}
