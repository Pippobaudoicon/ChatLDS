/**
 * Access tokens for Google APIs from a service account key in the environment (RS256 JWT
 * grant): one for Google Play Billing, one for the "answer ready" push. No SDK.
 */
import { createSign } from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
// Google access tokens live 60 minutes.
const TOKEN_CACHE_MS = 55 * 60 * 1000;

// One token per scope, so a problem with one API's access can't touch the other's.
const cachedTokens = new Map<string, { value: string; expiresAt: number }>();

type KeyVar = "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON" | "FIREBASE_SERVICE_ACCOUNT_JSON";

export function serviceAccountKey(name: KeyVar) {
  try {
    const key = JSON.parse(process.env[name] || "{}");
    if (key?.client_email && key.private_key) {
      return key as { client_email: string; private_key: string; project_id?: string };
    }
  } catch {
    // Reported as not configured, without echoing the secret.
  }
  return null;
}

/** After a 401: a rotated or revoked key must not keep failing for the token's cache life. */
export const forgetAccessToken = (scope: string) => void cachedTokens.delete(scope);

export async function googleAccessToken(scope: string, name: KeyVar): Promise<string> {
  const cached = cachedTokens.get(scope);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const key = serviceAccountKey(name);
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
