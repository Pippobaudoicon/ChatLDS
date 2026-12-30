import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// The public pages only.
export default function sitemap(): MetadataRoute.Sitemap {
  return ["/chat", "/novita", "/sign-up", "/sign-in", "/privacy-policy", "/delete-account"].map((path) => ({
    url: `${SITE_URL}${path}`,
  }));
}
