// This deployment's public origin, for the absolute URLs of link previews, robots.txt
// and the sitemap. Same split as src/lib/auth/hosts.ts.
export const IS_PRODUCTION = process.env.VERCEL_ENV === "production";

export const SITE_URL = IS_PRODUCTION
  ? "https://chatlds.it"
  : process.env.VERCEL_GIT_COMMIT_REF === "development"
    ? "https://dev.chatlds.it"
    : process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : `http://localhost:${process.env.PORT ?? 3000}`;

// app/opengraph-image.tsx. A page that sets its own `openGraph` replaces the root one, image
// included, so it lists this again.
export const OG_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: "ChatLDS, independent AI assistant: ask anything about The Church of Jesus Christ of Latter-day Saints",
};
