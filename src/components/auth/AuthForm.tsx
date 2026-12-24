"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { TextLanguage, UI_TEXT } from "@/components/chat/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient, GOOGLE_CLIENT_ID } from "@/lib/auth/client";
import { cn } from "@/lib/utils";

export type Copy = (typeof UI_TEXT)[TextLanguage]["auth"];
export type AuthMode = "sign-in" | "sign-up" | "reset";
// start: email and password (reset: only email). The others wait for an emailed code:
// verify = confirm a new account, code = sign in without password, newPassword = reset.
// totp: after the password, the authenticator app's code (admins only).
type EmailStep = "verify" | "code" | "newPassword";
type Step = "start" | EmailStep | "totp";

const LINK =
  "font-medium text-foreground underline-offset-4 hover:underline disabled:opacity-50";
const FIELD = "h-10 px-3";
const LABEL = "block space-y-1.5 text-xs font-medium text-muted-foreground";

export function errorText(t: Copy["form"], error: { code?: string; status?: number }) {
  if (error.code === "PASSWORD_ATTEMPTS") return t.errors.locked;
  if (error.code === "CODE_ATTEMPTS") return t.errors.codesLocked;
  if (error.status === 429) return t.errors.tooMany;
  switch (error.code) {
    case "PASSWORD_COMPROMISED":
      return t.errors.breached;
    case "DISPOSABLE_EMAIL":
      return t.errors.disposable;
    case "BOT_DETECTED":
      return t.errors.bot;
    case "INVALID_EMAIL_OR_PASSWORD":
      return t.errors.credentials;
    case "INVALID_OTP":
    case "INVALID_CODE":
    case "INVALID_BACKUP_CODE":
    case "OTP_EXPIRED":
      return t.errors.code;
    case "TOO_MANY_ATTEMPTS":
    case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
      return t.errors.attempts;
    case "INVALID_EMAIL":
      return t.errors.email;
    case "PASSWORD_TOO_SHORT":
    case "PASSWORD_TOO_LONG":
      return t.errors.password;
    default:
      return t.errors.generic;
  }
}

export function AuthForm({
  mode: initialMode,
  t,
  redirectTo,
  initialEmail = "",
  initialError = false,
}: {
  mode: AuthMode;
  t: Copy;
  redirectTo: string;
  initialEmail?: string;
  /** Back from Google without a session. */
  initialError?: boolean;
}) {
  const [mode, setMode] = useState(initialMode);
  const [step, setStep] = useState<Step>("start");
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ? t.form.errors.generic : "");

  // A full page load: the proxy then moves the guest's chats to the account.
  const done = () => window.location.assign(redirectTo);

  /** Runs one request; true when it worked, else the error is on screen. */
  async function run(
    request: () => Promise<{ error: { code?: string; status?: number } | null }>
  ): Promise<boolean> {
    setBusy(true);
    setError("");
    const { error } = await request().catch(() => ({ error: {} }));
    setBusy(false);
    if (!error) return true;
    if ("code" in error && error.code === "EMAIL_NOT_VERIFIED") {
      // The server has just sent a new code.
      setCode("");
      setStep("verify");
      return false;
    }
    // The code's step has no password field; the code is still good after choosing another.
    if (step === "verify" && "code" in error && error.code === "PASSWORD_COMPROMISED") switchMode("sign-up");
    setError(errorText(t.form, error));
    return false;
  }

  /** With the password; admins still have to give their app's code. */
  async function signIn() {
    let needsCode = false;
    const ok = await run(async () => {
      const res = await authClient.signIn.email({ email, password });
      needsCode = !!res.data && "twoFactorRedirect" in res.data && !!res.data.twoFactorRedirect;
      return res;
    });
    if (!ok) return;
    if (!needsCode) return done();
    setCode("");
    setStep("totp");
  }

  const sendCode = (next: EmailStep) =>
    run(() =>
      next === "newPassword"
        ? authClient.emailOtp.requestPasswordReset({ email })
        : authClient.emailOtp.sendVerificationOtp({
            email,
            type: next === "verify" ? "email-verification" : "sign-in",
          })
    );

  async function openStep(next: EmailStep) {
    if (!(await sendCode(next))) return;
    setCode("");
    setPassword("");
    setStep(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const otp = code.trim();
    if (step === "start") {
      if (mode === "reset") return openStep("newPassword");
      if (mode === "sign-in") return signIn();
      if (await run(() => authClient.signUp.email({ email, password, name: name.trim() }))) {
        setCode("");
        setStep("verify");
      }
      return;
    }
    if (step === "verify") {
      // The password typed here, whatever an earlier sign-up with this email said.
      const confirmed = { email, otp, password };
      if (await run(() => authClient.emailOtp.verifyEmail(confirmed))) done();
    } else if (step === "code") {
      if (await run(() => authClient.signIn.emailOtp({ email, otp }))) done();
    } else if (step === "totp") {
      if (await run(() => authClient.twoFactor.verifyTotp({ code: otp }))) done();
    } else if (await run(() => authClient.emailOtp.resetPassword({ email, otp, password }))) {
      await signIn();
    }
  }

  const google = () =>
    run(() =>
      authClient.signIn.social({
        provider: "google",
        callbackURL: redirectTo,
        errorCallbackURL: `/sign-in?error=google&redirect_url=${encodeURIComponent(redirectTo)}`,
      })
    );

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setStep("start");
    setError("");
  };

  const starting = step === "start";
  const heading =
    step === "totp"
      ? { title: t.form.totpTitle, subtitle: t.form.totpSubtitle }
      : !starting
        ? { title: t.form.codeTitle, subtitle: t.form.codeSent.replace("{email}", email) }
        : mode === "reset"
          ? { title: t.form.resetTitle, subtitle: t.form.resetSubtitle }
          : mode === "sign-up"
            ? t.signUp
            : t.signIn;
  const submitLabel = starting
    ? mode === "reset"
      ? t.form.sendCode
      : mode === "sign-up"
        ? t.form.signUp
        : t.form.signIn
    : step === "newPassword"
      ? t.form.savePassword
      : t.form.confirm;
  const asksPassword = starting ? mode !== "reset" : step === "newPassword";
  const newPassword = mode === "sign-up" || step === "newPassword";

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="font-serif text-4xl font-medium tracking-tight">{heading.title}</h1>
        <p className="text-sm text-muted-foreground">{heading.subtitle}</p>
      </div>

      {starting && mode !== "reset" && GOOGLE_CLIENT_ID && (
        <>
          <Button variant="outline" className="h-10 w-full" disabled={busy} onClick={google}>
            <GoogleMark />
            {t.form.google}
          </Button>
          <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            {t.form.or}
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      )}

      <form onSubmit={submit} className="space-y-4">
        {starting && mode === "sign-up" && (
          <label className={LABEL}>
            {t.form.name}
            <Input
              className={FIELD}
              autoComplete="name"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        {starting ? (
          <label className={LABEL}>
            {t.form.email}
            <Input
              className={FIELD}
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
        ) : (
          <label className={LABEL}>
            {t.form.code}
            <Input
              key={step}
              className={cn(FIELD, "text-center text-lg tracking-[0.4em] md:text-lg")}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\s*[0-9]{6}\s*"
              title={t.form.codeHint}
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
        )}
        {asksPassword && (
          <label className={LABEL}>
            {newPassword ? t.form.newPassword : t.form.password}
            <Input
              className={FIELD}
              type="password"
              autoComplete={newPassword ? "new-password" : "current-password"}
              minLength={newPassword ? 8 : undefined}
              maxLength={128}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="h-10 w-full" disabled={busy}>
          {submitLabel}
        </Button>
      </form>

      <div className="flex flex-wrap justify-between gap-x-4 gap-y-2 text-sm text-muted-foreground">
        {!starting ? (
          <>
            {step !== "totp" && (
              <button type="button" className={LINK} disabled={busy} onClick={() => sendCode(step)}>
                {t.form.resend}
              </button>
            )}
            <button type="button" className={LINK} onClick={() => switchMode(mode)}>
              {t.form.back}
            </button>
          </>
        ) : mode === "sign-in" ? (
          <>
            <button
              type="button"
              className={LINK}
              disabled={busy}
              onClick={(e) => {
                // The code needs only the email field.
                const form = e.currentTarget.closest("div.space-y-6")?.querySelector("form");
                const input = form?.querySelector<HTMLInputElement>('input[type="email"]');
                if (input?.reportValidity()) void openStep("code");
              }}
            >
              {t.form.emailCode}
            </button>
            <button type="button" className={LINK} onClick={() => switchMode("reset")}>
              {t.form.forgot}
            </button>
          </>
        ) : mode === "reset" ? (
          <button type="button" className={LINK} onClick={() => switchMode("sign-in")}>
            {t.form.back}
          </button>
        ) : null}
        {starting && mode !== "reset" && (
          <p className="w-full">
            {mode === "sign-in" ? t.signIn.actionText : t.signUp.actionText}{" "}
            <Link
              href={`${mode === "sign-in" ? "/sign-up" : "/sign-in"}?redirect_url=${encodeURIComponent(redirectTo)}`}
              className={LINK}
            >
              {mode === "sign-in" ? t.signIn.actionLink : t.signUp.actionLink}
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-4">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
    </svg>
  );
}
