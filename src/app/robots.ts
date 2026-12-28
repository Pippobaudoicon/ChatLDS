import type { MetadataRoute } from "next";
import { IS_PRODUCTION, SITE_URL } from "@/lib/site";

// Only production is indexed. Link-preview bots (WhatsApp, Slack, social networks)
// fetch a shared page directly and don't need it listed here.
export default function robots(): MetadataRoute.Robots {
  if (!IS_PRODUCTION) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // "/" redirects to /chat, which stays crawlable; a conversation (/chat/<id>) is private.
      // A shared chat (/share/<token>) stays crawlable too: its page says noindex, and preview bots read its title.
      disallow: ["/api/", "/chat/", "/search", "/memory", "/billing", "/account", "/two-factor"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
