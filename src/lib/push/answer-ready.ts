import { forgetAccessToken, googleAccessToken, serviceAccountKey } from "@/lib/google/service-account";

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

const KEY = "FIREBASE_SERVICE_ACCOUNT_JSON";
const projectId = () => serviceAccountKey(KEY)?.project_id;

export const isPushConfigured = () => !!projectId();

/**
 * Tells one Android device that an answer is ready (FCM HTTP v1). Never throws, and never
 * carries the question, the answer or the title: it goes through Google and shows on the
 * lock screen. The app has the words, under the two `_loc_key` string resources.
 */
export async function sendAnswerReady(token: string, conversationId: string): Promise<void> {
  if (!isPushConfigured()) return;
  try {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${projectId()}/messages:send`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${await googleAccessToken(SCOPE, KEY)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          message: {
            fid: token, // a Firebase installation ID: registration tokens are deprecated
            data: { conversationId },
            android: {
              priority: "HIGH",
              ttl: "3600s",
              notification: {
                title_loc_key: "push_answer_title",
                body_loc_key: "push_answer_body",
                channel_id: "answers",
                tag: conversationId,
              },
            },
          },
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (res.status === 401) forgetAccessToken(SCOPE);
    // Only the status: Google's error body can quote the device token.
    if (!res.ok) console.error("[push] answer ready failed", { status: res.status });
  } catch (error) {
    const { name, message } = error as Error;
    console.error("[push] answer ready failed", {
      error: message.startsWith("OAuth: ") ? message : name,
    });
  }
}
