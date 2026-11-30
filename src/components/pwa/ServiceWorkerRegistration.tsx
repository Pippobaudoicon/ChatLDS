"use client";

import { useEffect } from "react";

export function ServiceWorkerRegistration() {
  useEffect(() => {
    // After sign-out (/sign-in?signed_out=1) or account deletion
    // (/delete-account?deleted=1&signed_out=1), drop what this browser kept of
    // the chats: the sidebar's cached conversation list (titles) and the
    // service worker's cached pages, which include /chat/<id>.
    if (new URLSearchParams(window.location.search).has("signed_out")) {
      try {
        Object.keys(localStorage)
          .filter((key) => key.startsWith("chat:conversations:"))
          .forEach((key) => localStorage.removeItem(key));
      } catch {}
      if ("caches" in window) {
        void caches
          .keys()
          .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
          .catch(() => {});
      }
    }

    if (!("serviceWorker" in navigator)) return;

    if (process.env.NODE_ENV === "development") {
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        registrations.forEach((registration) => {
          void registration.unregister();
        });
      });
      return;
    }

    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .catch((err) => {
        console.warn("SW registration failed:", err);
      });
  }, []);

  return null;
}
