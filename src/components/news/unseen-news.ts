"use client";

import { useSyncExternalStore } from "react";
import { WHATS_NEW } from "@/lib/whats-new";

// The newest item this browser has opened /novita on.
const KEY = "news:seen";
const latest = WHATS_NEW[0].id;

function subscribe(onChange: () => void) {
  window.addEventListener(KEY, onChange);
  window.addEventListener("storage", onChange); // opened in another tab
  return () => {
    window.removeEventListener(KEY, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function isUnseen() {
  try {
    return localStorage.getItem(KEY) !== latest;
  } catch {
    return false;
  }
}

/** False on the server and while hydrating, so the dot never mismatches. */
export function useUnseenNews() {
  return useSyncExternalStore(subscribe, isUnseen, () => false);
}

export function markNewsSeen() {
  try {
    localStorage.setItem(KEY, latest);
  } catch {
    // ignore (private mode etc.)
  }
  window.dispatchEvent(new Event(KEY));
}

/** Purely visual: the control it sits on says it in words. Absolute, so nothing moves. */
export const NEWS_DOT = "pointer-events-none absolute h-2 w-2 rounded-full bg-purple-400";
