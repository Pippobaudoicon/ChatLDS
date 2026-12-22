import type { Metadata } from "next";
import { OG_IMAGE } from "@/lib/site";
import { UI_TEXT } from "@/components/chat/i18n";
import { redirect } from "next/navigation";
import { AuthShell, deviceLanguage } from "@/components/auth/AuthShell";
import { safeRedirect } from "@/lib/auth/safe-redirect";
import { getUserEmail, getUserId } from "@/lib/auth/user";

export async function generateMetadata(): Promise<Metadata> {
  const { meta } = UI_TEXT[await deviceLanguage()];
  return {
    title: meta.signInTitle,
    description: meta.signInDescription,
    openGraph: {
      type: "website",
      siteName: "ChatLDS",
      images: [OG_IMAGE],
      title: meta.signInTitle,
      description: meta.signInDescription,
      url: "/sign-in",
    },
  };
}

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_url?: string | string[]; reset?: string; error?: string }>;
}) {
  const { redirect_url, reset, error } = await searchParams;
  const redirectTo = safeRedirect(redirect_url);
  // Someone signed in comes here only to change their password (/account).
  if (reset !== "1" && (await getUserId())) redirect(redirectTo);
  return (
    <AuthShell
      mode={reset === "1" ? "reset" : "sign-in"}
      redirectTo={redirectTo}
      initialEmail={reset === "1" ? await getUserEmail() : undefined}
      initialError={!!error}
    />
  );
}
