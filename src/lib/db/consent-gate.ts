import { isGuestId } from "@/lib/auth/guest";
import { getUserPreferences } from "@/lib/db/user-settings";

/**
 * 403 for a signed-in user without the GDPR art. 9 consent, else null. Call it
 * before any model call or write of user text. Guests are only asked client-side.
 */
export async function consentRequiredResponse(
  userId: string,
  readPreferences: (
    userId: string
  ) => Promise<{ sensitiveDataConsent: unknown }> = getUserPreferences
): Promise<Response | null> {
  if (isGuestId(userId) || (await readPreferences(userId)).sensitiveDataConsent) return null;
  return Response.json({ error: "consent_required" }, { status: 403 });
}
