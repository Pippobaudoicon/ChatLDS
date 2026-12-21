// The header Vercel sets to the visitor's IP (same value as x-forwarded-for, but kept when
// another proxy sits in front) and never takes from the client. Absent locally.
export const CLIENT_IP_HEADER = "x-vercel-forwarded-for";

/** An IPv6 address counts as its /64: one connection has all of them. */
export function network(ip: string) {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.split("::").map((part) => (part ? part.split(":") : []));
  const zeros = Array(tail ? Math.max(0, 8 - head.length - tail.length) : 0).fill("0");
  return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(":");
}
