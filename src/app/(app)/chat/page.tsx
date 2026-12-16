import { getViewer, isGuestId } from "@/lib/auth/guest";
import { ChatInterface } from "@/components/chat/ChatInterface";
import { getUserPreferences } from "@/lib/db/user-settings";

export default async function NewChatPage() {
  const { userId } = await getViewer();
  const prefs = userId ? await getUserPreferences(userId) : null;

  return (
    <ChatInterface
      initialDefaultResponseStyle={prefs?.defaultResponseStyle}
      initialOnboardingStatus={prefs?.onboardingStatus}
      // False only after a withdrawal. Guests have no consent to give.
      initialSensitiveDataConsent={!userId || isGuestId(userId) || !!prefs?.sensitiveDataConsent}
    />
  );
}
