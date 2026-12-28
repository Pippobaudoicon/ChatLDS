"use client";

import { useEffect, useState } from "react";
import { Link2Icon, Trash2Icon } from "lucide-react";
import { ConfirmDialog } from "@/components/chat/ConfirmDialog";
import { formatText, uiText } from "@/components/chat/i18n";
import { useLanguage } from "@/components/chat/language-context";
import { Button } from "@/components/ui/button";
import { UI_LANGUAGE_BCP47 } from "@/lib/types";

type SharedLink = {
  conversationId: string;
  /** The answer it stops at; null for the whole chat. */
  upToMessageId: number | null;
  lastQuestion: string | null;
  title: string;
  url: string;
  updatedAt: string;
};

/** The user's open links: title, date, open, delete. */
export function SharedLinks({ className }: { className: string }) {
  const { language } = useLanguage();
  const text = uiText(language);
  const t = text.share;
  const [links, setLinks] = useState<SharedLink[] | null>(null);
  const [stopping, setStopping] = useState<SharedLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch("/api/conversations/shared")
      .then(async (response) => {
        if (!response.ok) throw new Error(`Shared links failed with status ${response.status}`);
        setLinks((await response.json()).items);
      })
      .catch((error) => {
        console.error("Failed to load shared links", error);
        setMessage(t.error);
      });
  }, [t]);

  async function remove({ conversationId, upToMessageId, url }: SharedLink) {
    setBusy(true);
    const upTo = upToMessageId === null ? "" : `?upTo=${upToMessageId}`;
    const response = await fetch(`/api/conversations/${conversationId}/share${upTo}`, { method: "DELETE" }).catch(() => null);
    setBusy(false);
    setStopping(null);
    // Not found: the chat was deleted meanwhile, and its link with it.
    const gone = response?.ok || response?.status === 404;
    if (gone) setLinks((current) => current!.filter((link) => link.url !== url));
    setMessage(gone ? t.stopped : t.error);
  }

  return (
    <section className={className}>
      <h2 className="text-sm font-medium">{t.listTitle}</h2>
      <p className="text-sm text-muted-foreground">
        {links ? (links.length ? t.listInfo : t.listEmpty) : !message && text.sidebar.loadingPage}
      </p>
      {!!links?.length && (
        <ul className="divide-y divide-border/60">
          {links.map((link) => {
            const { upToMessageId, lastQuestion, title, url, updatedAt } = link;
            const part = upToMessageId === null ? t.wholeChat : formatText(t.upToAnswer, { question: lastQuestion ?? "" });
            const removeLabel = `${formatText(t.remove, { title })}: ${part}`;
            return (
              <li key={url} className="flex items-center gap-3 py-2 text-sm">
                <a
                  href={url}
                  target="_blank"
                  rel="noopener"
                  className="flex min-w-0 flex-1 items-center gap-2 py-1 underline-offset-4 hover:underline"
                >
                  <Link2Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block truncate">{title}</span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">{part}</span>
                    <time dateTime={updatedAt} className="block text-xs text-muted-foreground">
                      {new Date(updatedAt).toLocaleDateString(UI_LANGUAGE_BCP47[language], { dateStyle: "medium" })}
                    </time>
                  </span>
                </a>
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={removeLabel}
                  title={removeLabel}
                  onClick={() => setStopping(link)}
                >
                  <Trash2Icon />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {message}
      </p>
      <ConfirmDialog
        open={!!stopping}
        busy={busy}
        title={t.stopTitle}
        description={t.stopInfo}
        cancel={text.sidebar.cancel}
        confirm={t.stop}
        onClose={() => setStopping(null)}
        onConfirm={() => stopping && void remove(stopping)}
      />
    </section>
  );
}
