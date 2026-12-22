import type { Metadata } from "next";
import { OG_IMAGE } from "@/lib/site";
import { UI_TEXT } from "@/components/chat/i18n";
import { redirect } from "next/navigation";
import { AuthShell, deviceLanguage } from "@/components/auth/AuthShell";
import { safeRedirect } from "@/lib/auth/safe-redirect";
import { getUserId } from "@/lib/auth/user";

export async function generateMetadata(): Promise<Metadata> {
  const { meta } = UI_TEXT[await deviceLanguage()];
  return {
    title: meta.signUpTitle,
    description: meta.signUpDescription,
    openGraph: {
      type: "website",
      siteName: "ChatLDS",
      images: [OG_IMAGE],
      title: meta.signUpTitle,
      description: meta.signUpDescription,
      url: "/sign-up",
    },
  };
}

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_url?: string | string[] }>;
}) {
  const redirectTo = safeRedirect((await searchParams).redirect_url);
  if (await getUserId()) redirect(redirectTo);
  return <AuthShell mode="sign-up" redirectTo={redirectTo} />;
}
