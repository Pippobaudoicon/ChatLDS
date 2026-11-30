"use client";

import { useState } from "react";

import { uiText } from "../i18n";

type UiText = ReturnType<typeof uiText>;

/**
 * Explicit GDPR art. 9 consent, shown in place of the composer until given.
 * Unticked by default; Continue stays disabled until the box is ticked. Works
 * for guests too (keyed by the guest id). Withdrawal: privacy-policy page.
 */
export function SensitiveDataConsent({
  text,
  onConsent,
}: {
  text: UiText;
  onConsent: () => void;
}) {
  const t = text.consent;
  const [checked, setChecked] = useState(false);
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
    <div className="rounded-3xl border border-border bg-card px-4 py-4 text-sm shadow-[0_8px_30px_-12px_rgb(0_0_0/0.5)]">
      <p className="font-medium text-foreground">{t.title}</p>
      <p className="mt-1 text-muted-foreground">{t.body}</p>
      <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-foreground">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => setChecked(event.currentTarget.checked)}
          className="mt-0.5 size-4 shrink-0 accent-foreground"
        />
        <span>
          {t.checkboxBefore}
          <a
            href="/privacy-policy"
            target="_blank"
            className="underline underline-offset-4 hover:text-foreground"
          >
            {t.policyLink}
          </a>
          {t.checkboxAfter}
        </span>
      </label>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{failed ? t.failed : t.withdrawNote}</p>
        <button
          type="button"
          disabled={!checked || saving}
          onClick={() => void submit()}
          className="ml-auto h-9 rounded-full bg-foreground px-4 text-sm font-medium text-background transition-opacity hover:opacity-85 disabled:bg-muted disabled:text-muted-foreground"
        >
          {t.continue}
        </button>
      </div>
    </div>
  );
}
