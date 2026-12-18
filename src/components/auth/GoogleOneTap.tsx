"use client";

import { useEffect } from "react";
import { authClient, GOOGLE_CLIENT_ID, useUser } from "@/lib/auth/client";

/** Google's "continue as…" prompt for signed-out visitors of the app pages. */
export function GoogleOneTap() {
  const { isLoaded, user } = useUser();
  const signedOut = isLoaded && !user;

  useEffect(() => {
    if (!signedOut || !GOOGLE_CLIENT_ID) return;
    // A full reload: the proxy moves the guest's chats to the account.
    authClient
      .oneTap({ fetchOptions: { onSuccess: () => window.location.reload() } })
      .catch(() => {}); // blocked or dismissed: the sign-in page is still there
  }, [signedOut]);

  return null;
}
