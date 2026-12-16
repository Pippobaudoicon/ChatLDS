"use client";

import { useState } from "react";

// Withdraws the sensitive-data consent of the signed-in account. The chat then
// shows a line to turn it back on.
export function WithdrawConsentButton() {
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");

  async function withdraw() {
    setState("busy");
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sensitiveDataConsent: false }),
      });
      setState(res.ok ? "done" : "failed");
    } catch {
      setState("failed");
    }
  }

  if (state === "done") {
    return (
      <p role="status" className="text-sm leading-7 text-emerald-300">
        Your consent has been withdrawn. ChatLDS will not answer you until you turn it back on, from
        the chat page or in the Android app&apos;s Settings.
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={() => void withdraw()}
        disabled={state === "busy"}
        className="inline-flex items-center justify-center rounded-lg border border-white/15 px-4 py-2 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-60"
      >
        Withdraw my consent
      </button>
      {state === "failed" && (
        <p className="text-sm text-red-300">
          Your consent could not be withdrawn. Please try again, or write to us.
        </p>
      )}
    </div>
  );
}
