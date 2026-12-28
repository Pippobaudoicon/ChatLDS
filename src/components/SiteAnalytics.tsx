"use client";

import { usePathname } from "next/navigation";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";

// Also when leaving one: Speed Insights may send the address of the page before.
const withoutShared = <T extends { url: string }>(event: T) => (event.url.includes("/share/") ? null : event);

/** Page views and speed, except on shared chats: their address is the secret that opens them. */
export function SiteAnalytics() {
  if (usePathname().startsWith("/share/")) return null;
  return (
    <>
      <Analytics beforeSend={withoutShared} />
      <SpeedInsights beforeSend={withoutShared} />
    </>
  );
}
