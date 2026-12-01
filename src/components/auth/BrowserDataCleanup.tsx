"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef } from "react";

import { clearChatBrowserData, createSignOutWatcher } from "@/lib/browser-data";

// Mounted once in the root layout, inside ClerkProvider.
export function BrowserDataCleanup() {
  const { isLoaded, userId } = useAuth();
  const watcher = useRef<ReturnType<typeof createSignOutWatcher> | null>(null);

  useEffect(() => {
    watcher.current ??= createSignOutWatcher(
      new URLSearchParams(window.location.search).has("signed_out")
    );
    if (watcher.current(isLoaded, userId ?? null)) {
      void clearChatBrowserData(window.localStorage, "caches" in window ? caches : undefined);
    }
  }, [isLoaded, userId]);

  return null;
}
