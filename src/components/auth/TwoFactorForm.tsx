"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { renderSVG } from "uqr";
import { errorText, type Copy } from "@/components/auth/AuthForm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth/client";
import { cn } from "@/lib/utils";

const LINK = "font-medium text-foreground underline-offset-4 hover:underline";
const FIELD = "h-10 px-3";
const LABEL = "block space-y-1.5 text-xs font-medium text-muted-foreground";

/**
 * The admin's authenticator code (/two-factor). Not on yet: password → scan → first code.
 * On: a code (or a backup code) every 12 hours, which the admin endpoints ask for.
 */
export function TwoFactorForm({ t, enabled, redirectTo }: { t: Copy; enabled: boolean; redirectTo: string }) {
  const [setup, setSetup] = useState<{ uri: string; backupCodes: string[] } | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const c = t.twoFactor;
  const asksPassword = !enabled && !setup;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const res = await (asksPassword
      ? authClient.twoFactor.enable({ password })
      : backup
        ? authClient.twoFactor.verifyBackupCode({ code: code.trim() })
        : authClient.twoFactor.verifyTotp({ code: code.trim() })
    ).catch(() => ({ data: null, error: {} as { code?: string; status?: number } }));
    setBusy(false);
    if (res.error) {
      return setError(res.error.code === "INVALID_PASSWORD" ? c.wrongPassword : errorText(t.form, res.error));
    }
    if (!asksPassword) return window.location.assign(redirectTo);
    const data = res.data as { totpURI: string; backupCodes: string[] };
    setPassword("");
    setSetup({ uri: data.totpURI, backupCodes: data.backupCodes });
  }

  const title = asksPassword ? c.enableTitle : setup ? c.scanTitle : t.form.totpTitle;
  const subtitle = asksPassword ? c.enableSubtitle : setup ? c.scanSubtitle : backup ? c.backupSubtitle : t.form.totpSubtitle;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="font-serif text-4xl font-medium tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{subtitle}</p>
      </div>

      {setup && (
        <div className="space-y-4">
          <div
            className="mx-auto size-48 rounded-lg bg-white p-2 [&>svg]:size-full"
            dangerouslySetInnerHTML={{ __html: renderSVG(setup.uri) }}
          />
          <p className="text-xs text-muted-foreground">
            {c.key}{" "}
            <code className="break-all font-mono text-foreground">{new URL(setup.uri).searchParams.get("secret")}</code>
          </p>
          <div className="space-y-1.5 rounded-lg border border-border p-3">
            <p className="text-xs font-medium">{c.backupTitle}</p>
            <p className="text-xs text-muted-foreground">{c.backupNote}</p>
            <ul className="grid grid-cols-2 gap-x-4 font-mono text-sm">
              {setup.backupCodes.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <form onSubmit={submit} className="space-y-4">
        {asksPassword ? (
          <label className={LABEL}>
            {t.form.password}
            <Input
              className={FIELD}
              type="password"
              autoComplete="current-password"
              maxLength={128}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        ) : (
          <label className={LABEL}>
            {backup ? c.backupCode : t.form.code}
            <Input
              key={String(backup)}
              className={cn(FIELD, !backup && "text-center text-lg tracking-[0.4em] md:text-lg")}
              inputMode={backup ? "text" : "numeric"}
              autoComplete="one-time-code"
              pattern={backup ? undefined : "\\s*[0-9]{6}\\s*"}
              title={backup ? undefined : t.form.codeHint}
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="h-10 w-full" disabled={busy}>
          {asksPassword ? c.next : t.form.confirm}
        </Button>
      </form>

      <p className="text-sm text-muted-foreground">
        {asksPassword ? (
          <>
            {c.noPassword}{" "}
            <Link href="/account" className={LINK}>
              {c.account}
            </Link>
          </>
        ) : enabled ? (
          <button type="button" className={LINK} onClick={() => (setBackup(!backup), setCode(""), setError(""))}>
            {backup ? c.useApp : c.useBackup}
          </button>
        ) : null}
      </p>
    </div>
  );
}
