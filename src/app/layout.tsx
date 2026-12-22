import type { Metadata, Viewport } from "next";
import { Fraunces, Geist, Geist_Mono } from "next/font/google";
import { deviceLanguage } from "@/components/auth/AuthShell";
import { UI_LANGUAGE_BCP47 } from "@/lib/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { ServiceWorkerRegistration } from "@/components/pwa/ServiceWorkerRegistration";
import { BrowserDataCleanup } from "@/components/auth/BrowserDataCleanup";
import { InstallPrompt } from "@/components/pwa/InstallPrompt";
import { SITE_URL } from "@/lib/site";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
  preload: true,
});

// Wordmark only ("ChatLDS" next to the logo).
const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

const description =
  "Free, independent AI assistant for your questions about The Church of Jesus Christ of Latter-day Saints. Answers grounded in official Church content, with cross-references and links to the sources.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "ChatLDS",
  description,
  // A page that sets its own openGraph replaces this one (the image, app/opengraph-image.tsx, stays).
  openGraph: { type: "website", siteName: "ChatLDS", title: "ChatLDS", description },
  twitter: { card: "summary_large_image" },
  icons: {
    icon: [
      { url: "/icons/icon0.svg", type: "image/svg+xml" },
      { url: "/icons/icon1.png", type: "image/png" },
    ],
    apple: "/icons/apple-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "ChatLDS",
  },
  other: {
    "mobile-web-app-capable": "yes",
    "apple-mobile-web-app-title": "ChatLDS",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#121212",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const lang = await deviceLanguage();
  return (
    <html
      lang={UI_LANGUAGE_BCP47[lang]}
      className={`${geistSans.variable} ${geistMono.variable} ${fraunces.variable} dark h-full antialiased`}
      suppressHydrationWarning
    >
      <head />
      <body className="h-full bg-background text-foreground">
        <TooltipProvider>{children}</TooltipProvider>
        <InstallPrompt />
        <ServiceWorkerRegistration />
        <BrowserDataCleanup />
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
