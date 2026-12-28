"use client";

import Link from "next/link";
import { useState } from "react";
import { SharedLinks } from "@/components/account/SharedLinks";
import { uiText } from "@/components/chat/i18n";
import { useLanguage } from "@/components/chat/language-context";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient, signOut, useUser } from "@/lib/auth/client";

const CARD = "space-y-3 rounded-lg border border-border/60 bg-card p-5";

export function AccountPageClient() {
  const { language } = useLanguage();
  const t = uiText(language).account;
  const { user } = useUser();
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (!user) return null;

  async function run(request: () => Promise<{ error: unknown }>, success: string) {
    setBusy(true);
    const { error } = await request().catch((error: unknown) => ({ error }));
    setBusy(false);
    setMessage(error ? t.failed : success);
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-6 md:px-8">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{user.email}</p>
        </header>

        <form
          className={CARD}
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () => authClient.updateUser({ name: (name ?? user.name).trim() }),
              t.saved
            );
          }}
        >
          <label className="block space-y-1.5 text-sm font-medium">
            {t.name}
            <Input
              autoComplete="name"
              maxLength={100}
              value={name ?? user.name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <Button type="submit" variant="outline" disabled={busy}>
            {t.save}
          </Button>
        </form>

        <section className={CARD}>
          <h2 className="text-sm font-medium">{t.password}</h2>
          <p className="text-sm text-muted-foreground">{t.passwordNote}</p>
          <Link
            href="/sign-in?reset=1&redirect_url=%2Faccount"
            className={buttonVariants({ variant: "outline" })}
          >
            {t.changePassword}
          </Link>
        </section>

        <SharedLinks className={CARD} />

        <section className={CARD}>
          <h2 className="text-sm font-medium">{t.devices}</h2>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => run(() => authClient.revokeOtherSessions(), t.othersSignedOut)}
            >
              {t.signOutOthers}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => signOut()}>
              {t.signOut}
            </Button>
          </div>
        </section>

        <p role="status" className="min-h-5 text-sm text-muted-foreground">
          {message}
        </p>
        <Link
          href="/delete-account"
          className="w-fit text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          {t.deleteAccount}
        </Link>
      </div>
    </div>
  );
}
