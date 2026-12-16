import { isGuestId } from "@/lib/auth/guest";
import { getUserPreferences } from "@/lib/db/user-settings";

/**
 * 403 for a signed-in user who withdrew the GDPR art. 9 consent, else null (the
 * read records it on first use). Call it before any model call or write of user
 * text. Guests are not asked.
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
