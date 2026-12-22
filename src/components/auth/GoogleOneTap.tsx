"use client";

import Script from "next/script";
import { useEffect } from "react";
import { authClient, GOOGLE_CLIENT_ID, useUser } from "@/lib/auth/client";

type GoogleId = {
  initialize(options: {
    client_id: string;
    callback: (response: { credential: string }) => void;
    cancel_on_tap_outside: boolean;
    itp_support: boolean;
  }): void;
  prompt(): void;
  cancel(): void;
};
const googleId = () =>
  (window as { google?: { accounts?: { id?: GoogleId } } }).google?.accounts?.id;

/** Signs in with the token Google gives, on the endpoint the apps use too. */
async function signIn(token: string) {
  const { error } = await authClient.signIn
    .social({ provider: "google", idToken: { token } })
    .catch(() => ({ error: {} }));
  // A full page load: the proxy then moves the guest's chats to the account.
  if (!error) return window.location.reload();
  const here = window.location.pathname + window.location.search;
  window.location.assign(`/sign-in?error=google&redirect_url=${encodeURIComponent(here)}`);
}

function Prompt() {
  useEffect(() => () => googleId()?.cancel(), []);
  return (
    <Script
      src="https://accounts.google.com/gsi/client"
      onReady={() => {
        const id = googleId();
        id?.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: ({ credential }) => void signIn(credential),
          cancel_on_tap_outside: false,
          itp_support: true, // Safari and Firefox
        });
        id?.prompt();
      }}
    />
  );
}

/** Google One Tap for signed-out visitors. Google's script loads only for them. */
export function GoogleOneTap() {
  const { isLoaded, user } = useUser();
  return GOOGLE_CLIENT_ID && isLoaded && !user ? <Prompt /> : null;
}
