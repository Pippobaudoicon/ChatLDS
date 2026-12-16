"use client";

import { useState } from "react";

import { uiText } from "../i18n";

type UiText = ReturnType<typeof uiText>;

/** Shown in place of the composer after a consent withdrawal, to turn it back on. */
export function ConsentWithdrawn({
  text,
  onConsent,
}: {
  text: UiText;
  onConsent: () => void;
}) {
  const t = text.consent;
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function turnOn() {
    setSaving(true);
    setFailed(false);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sensitiveDataConsent: true }),
      });
      if (!res.ok) throw new Error(`consent ${res.status}`);
      onConsent();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  return (
    <p className="text-center text-sm text-muted-foreground">
      {t.withdrawn}{" "}
      <button
        type="button"
        disabled={saving}
        onClick={() => void turnOn()}
        className="font-medium text-foreground underline underline-offset-4 disabled:opacity-50"
      >
        {t.turnOn}
      </button>
      {failed && (
        <span role="alert" className="block text-xs text-destructive">
          {t.failed}
        </span>
      )}
    </p>
  );
}
