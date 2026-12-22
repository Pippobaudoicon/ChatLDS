import type { Metadata } from "next";
import { OG_IMAGE } from "@/lib/site";
import { deviceLanguage } from "@/components/auth/AuthShell";
import { UI_TEXT } from "@/components/chat/i18n";
import { getViewer } from "@/lib/auth/guest";
import { ChatInterface } from "@/components/chat/ChatInterface";
import { getUserPreferences } from "@/lib/db/user-settings";

export async function generateMetadata(): Promise<Metadata> {
  const { meta } = UI_TEXT[await deviceLanguage()];
  return {
    title: meta.chatTitle,
    description: meta.chatDescription,
    openGraph: {
      type: "website",
      siteName: "ChatLDS",
      images: [OG_IMAGE],
      title: meta.chatTitle,
      description: meta.chatDescription,
      url: "/chat",
    },
  };
}

export default async function NewChatPage() {
  const { userId } = await getViewer();
  const prefs = userId ? await getUserPreferences(userId) : null;

  return (
    <ChatInterface
      initialDefaultResponseStyle={prefs?.defaultResponseStyle}
      initialOnboardingStatus={prefs?.onboardingStatus}
    />
  );
}
