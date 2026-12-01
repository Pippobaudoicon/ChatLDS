import { getViewer } from "@/lib/auth/guest";
import {
  getUserPreferences,
  setDefaultResponseStyle,
  setOnboardingState,
  setSensitiveDataConsent,
} from "@/lib/db/user-settings";
import { badRequestFromZod, userSettingsSchema } from "@/lib/api/validation";

export const runtime = "nodejs";

// GET /api/settings — the current user's persistent preferences.
export async function GET() {
  const { userId } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const prefs = await getUserPreferences(userId);
  return Response.json(prefs, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

// PUT /api/settings — update whichever persistent preferences are present
// (default response style, onboarding tour state, sensitive-data consent).
export async function PUT(req: Request) {
  const { userId } = await getViewer();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const parsed = userSettingsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return badRequestFromZod(parsed.error);

  const { defaultResponseStyle, onboardingStatus, onboardingStep, sensitiveDataConsent } =
    parsed.data;

  if (defaultResponseStyle !== undefined) {
    await setDefaultResponseStyle(userId, defaultResponseStyle);
  }
  if (onboardingStatus !== undefined || onboardingStep !== undefined) {
    await setOnboardingState(userId, {
      status: onboardingStatus,
      step: onboardingStep,
    });
  }

  if (sensitiveDataConsent !== undefined) {
    await setSensitiveDataConsent(userId, sensitiveDataConsent);
  }

  return Response.json(await getUserPreferences(userId));
}
