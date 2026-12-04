"use client";

import { useState } from "react";

import { uiText } from "../i18n";

type UiText = ReturnType<typeof uiText>;

/**
 * Explicit GDPR art. 9 consent, shown in place of the composer until given: one
 * line and one button, a bottom drawer on mobile. Works for guests too (keyed by
 * the guest id). Withdrawal: privacy-policy page.
 */
export function SensitiveDataConsent({
  text,
  onConsent,
}: {
  text: UiText;
  onConsent: () => void;
}) {
  const t = text.consent;
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit() {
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
    <div className="text-center text-sm max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-40 max-md:rounded-t-3xl max-md:border-t max-md:border-border max-md:bg-card max-md:px-5 max-md:pt-5 max-md:pb-[calc(env(safe-area-inset-bottom)+1rem)] max-md:shadow-[0_-8px_30px_-12px_rgb(0_0_0/0.5)]">
      <p className="text-balance text-foreground">{t.line}</p>
      <button
        type="button"
        disabled={saving}
        onClick={() => void submit()}
        className="mt-3 h-11 w-full rounded-full bg-foreground px-5 font-medium text-background transition-opacity hover:opacity-85 disabled:opacity-50 md:h-10 md:w-auto"
      >
        {t.accept}
      </button>
      {failed && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {t.failed}
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        <a
          href="/privacy-policy#consent"
          target="_blank"
          className="underline underline-offset-4 hover:text-foreground"
        >
          {t.policyLink}
        </a>
        {" · "}
        {t.withdrawNote}
      </p>
    </div>
  );
}
