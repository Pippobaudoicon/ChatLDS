"use client";

import { usePathname } from "next/navigation";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";

/** Page views and speed, except on shared chats: their address is the secret that opens them. */
export function SiteAnalytics() {
  if (usePathname().startsWith("/share/")) return null;
  return (
    <>
      <Analytics />
      <SpeedInsights />
    </>
  );
}
