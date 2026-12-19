import type { NextConfig } from 'next';
import { ADMIN_ORIGIN } from './src/lib/auth/hosts';

const nextConfig: NextConfig = {
  env: {
    REALTIME_MODEL: process.env.REALTIME_MODEL || "openai/gpt-realtime-mini",
    // Always inlined, also when unset, so the build drops the Sentinel client (lib/auth/client.ts).
    NEXT_PUBLIC_BETTER_AUTH_SENTINEL: process.env.NEXT_PUBLIC_BETTER_AUTH_SENTINEL || "",
  },
  serverExternalPackages: ["mermaid"],
  experimental: {
    optimizeCss: true,
    optimizeServerReact: true,
  },
  allowedDevOrigins: ["localhost", "192.168.1.11", "10.1.4.28"],
  // "/" has no page of its own: redirect before anything renders (an in-app
  // navigation to a page that only calls redirect() could stall on a blank screen).
  async redirects() {
    return [{ source: "/", destination: "/chat", permanent: false }];
  },
  async headers() {
    return [
      // The admin app calls Better Auth from the browser, with the session cookie.
      ...(ADMIN_ORIGIN
        ? [
            {
              source: "/api/auth/:path*",
              headers: [
                { key: "Access-Control-Allow-Origin", value: ADMIN_ORIGIN },
                { key: "Access-Control-Allow-Credentials", value: "true" },
                { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
                { key: "Access-Control-Allow-Headers", value: "content-type" },
              ],
            },
          ]
        : []),
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Content-Type",
            value: "application/javascript; charset=utf-8",
          },
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Content-Security-Policy",
            value: "default-src 'self'; script-src 'self'",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
