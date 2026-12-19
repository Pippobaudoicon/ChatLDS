"use client";

import { sentinelClient } from "@better-auth/infra/client";
import { emailOTPClient, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Public by design: it names our app to Google. Unset = no Google sign-in.
export const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "";

export const authClient = createAuthClient({
  // A refetch on focus would show a signed-out visitor as "loading" again.
  sessionOptions: { refetchOnWindowFocus: false },
  plugins: [
    emailOTPClient(),
    twoFactorClient(),
    // Solves the challenge a dev server may ask for. NOT inert otherwise: on every page load
    // it sends a device fingerprint and the URL to Better Auth Inc. (kv.better-auth.com).
    // Never set the flag on Production; unset, the build leaves this code out.
    ...(process.env.NEXT_PUBLIC_BETTER_AUTH_SENTINEL === "1"
      ? [sentinelClient({ autoSolveChallenge: true })]
      : []),
  ],
});

/** The signed-in user in the browser. `user` is null for guests once loaded. */
export function useUser() {
  const { data, isPending } = authClient.useSession();
  return { isLoaded: !isPending, user: data?.user ?? null };
}

/** Signs this browser out; `signed_out` clears what it kept (BrowserDataCleanup). */
export async function signOut(to = "/sign-in?signed_out=1") {
  await authClient.signOut();
  window.location.assign(to);
}
