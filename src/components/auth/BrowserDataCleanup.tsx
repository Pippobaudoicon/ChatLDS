"use client";

import { useEffect, useRef } from "react";

import { useUser } from "@/lib/auth/client";
import { clearChatBrowserData, createSignOutWatcher } from "@/lib/browser-data";

// Mounted once in the root layout.
export function BrowserDataCleanup() {
  const { isLoaded, user } = useUser();
  const userId = user?.id ?? null;
  const watcher = useRef<ReturnType<typeof createSignOutWatcher> | null>(null);

  useEffect(() => {
    watcher.current ??= createSignOutWatcher(
      new URLSearchParams(window.location.search).has("signed_out")
    );
    if (watcher.current(isLoaded, userId)) {
      void clearChatBrowserData(window.localStorage, "caches" in window ? caches : undefined);
    }
  }, [isLoaded, userId]);

  return null;
}
