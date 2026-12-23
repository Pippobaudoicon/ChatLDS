import { forgetAccessToken, googleAccessToken, serviceAccountKey } from "@/lib/google/service-account";

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const KEY = "FIREBASE_SERVICE_ACCOUNT_JSON";
const projectId = () => serviceAccountKey(KEY)?.project_id;

export const isPushConfigured = () => !!projectId();

/** One message to Firebase Cloud Messaging (HTTP v1). */
export async function sendFcm(message: object): Promise<Response> {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId()}/messages:send`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await googleAccessToken(SCOPE, KEY)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) forgetAccessToken(SCOPE);
  return res;
}
