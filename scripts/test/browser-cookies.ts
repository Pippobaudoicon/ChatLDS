/**
 * The cookies a browser sends back after this answer: the last value of each name, without the
 * ones it was told to delete. On the hosts that share the session cookie every sign-in also
 * deletes the old one of the same name.
 */
export function cookieOf(headers: Headers): string {
  const jar = new Map<string, string>();
  for (const cookie of headers.getSetCookie()) {
    if (/max-age=0/i.test(cookie)) continue;
    const [pair] = cookie.split(";");
    jar.set(pair.slice(0, pair.indexOf("=")), pair);
  }
  return [...jar.values()].join("; ");
}
