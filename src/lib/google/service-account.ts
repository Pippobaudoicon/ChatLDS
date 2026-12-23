/**
 * Access tokens for Google APIs from the one service account (RS256 JWT grant), used by
 * Google Play Billing and the "answer ready" push. No SDK.
 */
import { createSign } from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
// Google access tokens live 60 minutes.
const TOKEN_CACHE_MS = 55 * 60 * 1000;

// One token per scope, so a problem with one API's access can't touch the other's.
const cachedTokens = new Map<string, { value: string; expiresAt: number }>();

function serviceAccountKey() {
  try {
    const key = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || "{}");
    if (key?.client_email && key.private_key) {
      return key as { client_email: string; private_key: string };
    }
  } catch {
    // Reported as not configured, without echoing the secret.
  }
  return null;
}

export const hasServiceAccount = () => serviceAccountKey() !== null;

/** After a 401: a rotated or revoked key must not keep failing for the token's cache life. */
export const forgetAccessToken = (scope: string) => void cachedTokens.delete(scope);

export async function googleAccessToken(scope: string): Promise<string> {
  const cached = cachedTokens.get(scope);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const key = serviceAccountKey();
  if (!key) throw new Error("OAuth: no service-account key");

  const iat = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: "RS256", typ: "JWT" },
    { iss: key.client_email, scope, aud: TOKEN_URL, iat, exp: iat + 3600 },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key, "base64url");

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch((err) => {
    throw new Error(`OAuth: Google request failed: ${(err as Error).name}`);
  });
  if (!res.ok) throw new Error(`OAuth: Google ${res.status}`);
  const { access_token } = (await res.json()) as { access_token: string };
  cachedTokens.set(scope, { value: access_token, expiresAt: Date.now() + TOKEN_CACHE_MS });
  return access_token;
}
