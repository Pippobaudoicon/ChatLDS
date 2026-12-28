"use client";

import { useState, type ComponentProps } from "react";
import Link from "next/link";
import { Drawer } from "@base-ui/react/drawer";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  InfoIcon,
  Link2Icon,
  Link2OffIcon,
  RefreshCwIcon,
  SendIcon,
  ShareIcon,
  XIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { FeatureGate } from "@/components/ui/feature-gate";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { UI_LANGUAGE_BCP47, type UiLanguage } from "@/lib/types";
import { cn } from "@/lib/utils";

import { formatText, uiText } from "./i18n";

/** What /api/conversations/[id]/share answers. */
type ShareState = {
  title: string;
  shared: { url: string; title: string; updatedAt: string } | null;
};

/**
 * The "Share chat" button of the top bar and its window: a bottom sheet to drag away on phones,
 * centered from `md` up. Mount it with the conversation as `key`.
 */
export function ShareChat({
  conversationId,
  isGuest,
  language,
}: {
  conversationId: string;
  isGuest: boolean;
  language: UiLanguage;
}) {
  const text = uiText(language);
  const t = text.share;
  const [state, setState] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const [copied, setCopied] = useState(false);

  async function call(method: "GET" | "POST" | "PUT" | "DELETE", done?: string) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    setCopied(false);
    try {
      const response = await fetch(`/api/conversations/${conversationId}/share`, { method });
      if (response.status === 409) {
        setNotice({ text: t.notReady, isError: true });
        return;
      }
      if (!response.ok) throw new Error(`Share failed with status ${response.status}`);
      const next = (await response.json()) as ShareState;
      setState(next);
      // An update of a chat closed from another device leaves it closed: nothing was updated.
      if (done && (method === "DELETE" || next.shared)) setNotice({ text: done });
    } catch (error) {
      console.error("Failed to share conversation", error);
      setNotice({ text: t.error, isError: true });
    } finally {
      setBusy(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setNotice({ text: text.chat.copied });
    } catch {
      setNotice({ text: t.copyFailed, isError: true });
    }
  }

  const shared = state?.shared;
  const action = { disabled: busy, focusableWhenDisabled: true } as const;
  const trigger = {
    "aria-label": t.button,
    className:
      "flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:px-2.5",
    children: (
      <>
        <ShareIcon className="h-[18px] w-[18px]" />
        <span className="hidden md:inline">{t.short}</span>
      </>
    ),
  };

  return (
    <Drawer.Root
      onOpenChange={(open) => {
        if (!open) return;
        setState(null);
        void call("GET");
      }}
    >
      <FeatureGate
        locked={isGuest}
        title={t.button}
        message={text.sidebar.guestLocked.share}
        action={text.chat.guestUsageAction}
        href="/sign-up"
      >
        {isGuest ? <button type="button" {...trigger} /> : <Drawer.Trigger {...trigger} />}
      </FeatureGate>
      <Drawer.Portal>
        <Drawer.Backdrop className="fixed inset-0 z-50 bg-black/50 transition-opacity duration-300 data-ending-style:opacity-0 data-starting-style:opacity-0 data-swiping:duration-0" />
        <Drawer.Viewport className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-4">
          <Drawer.Popup className="max-h-[85dvh] w-full overflow-y-auto overscroll-contain rounded-t-2xl bg-popover px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none [transform:translateY(var(--drawer-swipe-movement-y))] transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-ending-style:[transform:translateY(100%)] data-starting-style:[transform:translateY(100%)] data-swiping:duration-0 motion-reduce:transition-none md:max-w-md md:rounded-xl md:p-5 md:data-ending-style:[transform:scale(0.97)] md:data-ending-style:opacity-0 md:data-starting-style:[transform:scale(0.97)] md:data-starting-style:opacity-0">
            <div aria-hidden="true" className="mx-auto mb-3 h-1 w-9 rounded-full bg-muted-foreground/40 md:hidden" />
            <Drawer.Content className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <Drawer.Title className="font-heading text-base font-medium">
                  {shared ? t.sharedTitle : t.button}
                </Drawer.Title>
                <Drawer.Close aria-label={t.close} render={<Button variant="ghost" size="icon" />}>
                  <XIcon />
                </Drawer.Close>
              </div>
              {state ? (
                <>
                  {!shared && (
                    <div className="flex gap-2.5 rounded-xl bg-foreground/5 px-3 py-2.5">
                      <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <div>
                        <p className="font-medium">{t.checkTitle}</p>
                        <p className="text-muted-foreground">{t.check}</p>
                      </div>
                    </div>
                  )}
                  <Drawer.Description className="text-muted-foreground">
                    {shared
                      ? formatText(t.sharedInfo, {
                          date: new Date(shared.updatedAt).toLocaleString(UI_LANGUAGE_BCP47[language], {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }),
                        })
                      : t.warning}{" "}
                    {shared && (
                      <Link href="/account" className="underline underline-offset-4 hover:text-foreground">
                        {t.manage}
                      </Link>
                    )}
                  </Drawer.Description>
                  <div>
                    <p className="text-xs text-muted-foreground">{t.titleLabel}</p>
                    <p className="font-medium break-words">{shared?.title ?? state.title}</p>
                    {!shared && <p className="text-xs text-muted-foreground">{t.renameHint}</p>}
                  </div>
                  <InputGroup className="h-12 rounded-full pl-2">
                    <InputGroupInput
                      readOnly
                      value={shared?.url ?? ""}
                      placeholder="chatlds.it/share/…"
                      aria-label={t.link}
                      onFocus={(event) => event.target.select()}
                    />
                    <InputGroupAddon align="inline-end">
                      {shared ? (
                        <Button size="lg" className="rounded-full px-3.5" onClick={() => void copy(shared.url)}>
                          {copied ? <CheckIcon /> : <CopyIcon />}
                          {t.copy}
                        </Button>
                      ) : (
                        <Button
                          {...action}
                          size="lg"
                          className="rounded-full px-3.5 data-disabled:opacity-50"
                          onClick={() => void call("POST", t.created)}
                        >
                          <Link2Icon />
                          {t.create}
                        </Button>
                      )}
                    </InputGroupAddon>
                  </InputGroup>
                  {shared && (
                    <>
                      <div className="grid auto-cols-fr grid-flow-col gap-2 pt-1">
                        <RoundAction {...action} label={t.update} onClick={() => void call("PUT", t.updated)}>
                          <RefreshCwIcon />
                        </RoundAction>
                        {"share" in navigator && (
                          <RoundAction
                            label={t.send}
                            onClick={() => void navigator.share({ title: shared.title, url: shared.url }).catch(() => {})}
                          >
                            <SendIcon />
                          </RoundAction>
                        )}
                        <RoundAction
                          label={t.open}
                          nativeButton={false}
                          render={<a href={shared.url} target="_blank" rel="noopener" />}
                        >
                          <ExternalLinkIcon />
                        </RoundAction>
                        <RoundAction
                          {...action}
                          label={t.stop}
                          className="text-destructive"
                          onClick={() => void call("DELETE", t.stopped)}
                        >
                          <Link2OffIcon />
                        </RoundAction>
                      </div>
                      <p className="text-xs text-muted-foreground">{formatText(t.updateHint, { title: state.title })}</p>
                    </>
                  )}
                </>
              ) : (
                busy && <p className="py-6 text-muted-foreground">{text.sidebar.loadingPage}</p>
              )}
              <p role="status" className={`min-h-5 ${notice?.isError ? "text-destructive" : "text-muted-foreground"}`}>
                {notice?.text}
              </p>
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** A round icon with its name below. */
function RoundAction({ label, className, children, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Button
      variant="ghost"
      className={cn("h-auto flex-col justify-start gap-1.5 rounded-xl px-1 py-2 data-disabled:opacity-50", className)}
      {...props}
    >
      <span className="flex size-11 items-center justify-center rounded-full bg-foreground/10">{children}</span>
      <span className="text-xs font-normal whitespace-normal text-muted-foreground">{label}</span>
    </Button>
  );
}
