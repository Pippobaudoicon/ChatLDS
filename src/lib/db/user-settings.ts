import { eq, isNull } from "drizzle-orm";
import { isGuestId } from "@/lib/auth/guest";
import { getDb } from "@/lib/db";
import { userSettings } from "@/lib/db/schema";
import {
  coerceResponseStyle,
  DEFAULT_RESPONSE_STYLE,
  type ResponseStyleId,
} from "@/lib/rag/system-prompt";
import {
  coerceOnboardingStatus,
  type OnboardingStatus,
} from "@/lib/onboarding/steps";

// The privacy policy's "Last updated" date (src/app/privacy-policy/page.tsx).
// Stored with each consent so we know which text the user agreed to.
export const PRIVACY_POLICY_VERSION = "2026-12-16";
// Stored as the version, with no date, after a withdrawal: it is what keeps a
// withdrawn user from being recorded again.
const WITHDRAWN = "withdrawn";

const newConsent = () => ({
  sensitiveDataConsentAt: new Date(),
  sensitiveDataConsentVersion: PRIVACY_POLICY_VERSION,
});

export interface SensitiveDataConsent {
  version: string;
  consentedAt: string; // ISO 8601
}

export interface UserPreferences {
  defaultResponseStyle: ResponseStyleId;
  onboardingStatus: OnboardingStatus;
  onboardingStep: number;
  // GDPR art. 9 consent; null = withdrawn, or a guest.
  sensitiveDataConsent: SensitiveDataConsent | null;
}

/**
 * Read a user's persistent preferences, with system defaults for what is not
 * stored. The consent comes with using ChatLDS signed in: this records it on
 * first use (guests never). Stored values are coerced so a stale/invalid style
 * or status can never reach the model/UI.
 */
export async function getUserPreferences(
  userId: string,
  db = getDb()
): Promise<UserPreferences> {
  const find = () =>
    db.query.userSettings.findFirst({ where: eq(userSettings.clerkUserId, userId) });
  let row = await find();
  if (!isGuestId(userId) && !row?.sensitiveDataConsentVersion) {
    const consent = newConsent();
    const [recorded] = await db
      .insert(userSettings)
      .values({ clerkUserId: userId, ...consent })
      .onConflictDoUpdate({
        target: userSettings.clerkUserId,
        set: { ...consent, updatedAt: new Date() },
        setWhere: isNull(userSettings.sensitiveDataConsentVersion),
      })
      .returning();
    // Nothing returned: another request recorded or withdrew it in the meantime.
    row = recorded ?? (await find());
  }
  return {
    defaultResponseStyle: row
      ? coerceResponseStyle(row.defaultResponseStyle)
      : DEFAULT_RESPONSE_STYLE,
    onboardingStatus: row ? coerceOnboardingStatus(row.onboardingStatus) : "pending",
    onboardingStep: row ? Math.max(0, row.onboardingStep) : 0,
    sensitiveDataConsent:
      row?.sensitiveDataConsentAt && row.sensitiveDataConsentVersion
        ? {
            version: row.sensitiveDataConsentVersion,
            consentedAt: row.sensitiveDataConsentAt.toISOString(),
          }
        : null,
  };
}

/**
 * Give (true) or withdraw (false) the consent to process sensitive data,
 * creating the settings row if needed. Giving it stamps the current time and
 * policy version; withdrawing clears the date and marks the version.
 */
export async function setSensitiveDataConsent(
  userId: string,
  given: boolean,
  db = getDb()
): Promise<void> {
  const consent = given
    ? newConsent()
    : { sensitiveDataConsentAt: null, sensitiveDataConsentVersion: WITHDRAWN };
  await db
    .insert(userSettings)
    .values({ clerkUserId: userId, ...consent })
    .onConflictDoUpdate({
      target: userSettings.clerkUserId,
      set: { ...consent, updatedAt: new Date() },
    });
}

/**
 * Set a user's default response style, creating the settings row if needed.
 */
export async function setDefaultResponseStyle(
  userId: string,
  style: ResponseStyleId
): Promise<void> {
  const db = getDb();
  const now = new Date();
  await db
    .insert(userSettings)
    .values({ clerkUserId: userId, defaultResponseStyle: style })
    .onConflictDoUpdate({
      target: userSettings.clerkUserId,
      set: { defaultResponseStyle: style, updatedAt: now },
    });
}

/**
 * Upsert the onboarding tour state, writing only the provided fields. Status is
 * only ever moved to a terminal value by the caller; this never resets it to
 * 'pending'.
 */
export async function setOnboardingState(
  userId: string,
  state: { status?: OnboardingStatus; step?: number }
): Promise<void> {
  const db = getDb();
  const now = new Date();
  const update: { onboardingStatus?: OnboardingStatus; onboardingStep?: number; updatedAt: Date } = {
    updatedAt: now,
  };
  if (state.status !== undefined) update.onboardingStatus = state.status;
  if (state.step !== undefined) update.onboardingStep = Math.max(0, Math.floor(state.step));

  await db
    .insert(userSettings)
    .values({
      clerkUserId: userId,
      onboardingStatus: state.status ?? "pending",
      onboardingStep: update.onboardingStep ?? 0,
    })
    .onConflictDoUpdate({
      target: userSettings.clerkUserId,
      set: update,
    });
}
