import { cache } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { deviceLanguage } from "@/components/auth/AuthShell";
import { sourceLabel, UI_TEXT, type TextLanguage } from "@/components/chat/i18n";
import { Button } from "@/components/ui/button";
import { getSharedChat } from "@/lib/chat/share";
import { OG_IMAGE } from "@/lib/site";
import type { SharedMessage } from "@/lib/types";

interface Props {
  params: Promise<{ token: string }>;
}

// By token: the title and the page ask in the same request, and it is read once.
const sharedChat = cache(async (token: string) => (await getSharedChat(token)) ?? notFound());

// Never indexed, and robots.txt must not block it: a crawler has to read this tag, and the bots
// that make link previews have to read the title.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { title } = await sharedChat((await params).token);
  const { description } = UI_TEXT[await deviceLanguage()].share.page;
  return {
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: { type: "article", siteName: "ChatLDS", title, description, images: [OG_IMAGE] },
  };
}

// The public, read-only copy of a chat. It knows only what the copy holds (toSharedMessages).
export default async function SharedChatPage({ params }: Props) {
  const { title, messages } = await sharedChat((await params).token);
  const language = await deviceLanguage();
  const { app, chat, share } = UI_TEXT[language];
  // No prefetch: /chat gives its visitors the guest cookie, and a reader must not get one.
  const tryIt = (
    <Button size="lg" className="px-4" render={<Link href="/chat" prefetch={false} />} nativeButton={false}>
      {share.page.tryIt}
    </Button>
  );

  // <html>/<body> are overflow-hidden for the app shell, so the page scrolls in here.
  return (
    <div className="h-dvh overflow-y-auto">
      <header className="sticky top-0 z-10 border-b border-border bg-background pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-3 px-4">
          <Link href="/chat" prefetch={false} className="flex items-center gap-2 rounded-lg">
            <Image src="/icons/logo-mark-white.png" alt="" width={28} height={28} unoptimized />
            <span className="font-brand text-lg font-semibold tracking-[-0.025em]">ChatLDS</span>
          </Link>
          {tryIt}
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">
        <p className="text-sm text-muted-foreground">{share.page.label}</p>
        <h1 className="mt-1 mb-8 text-2xl font-semibold tracking-tight break-words">{title}</h1>
        <div className="space-y-8">
          {messages.map((message, i) => (
            <Message key={i} from={message.role}>
              <MessageContent>
                <MessageResponse>{message.text}</MessageResponse>
                {message.sources.length > 0 && <CitedSources sources={message.sources} language={language} />}
              </MessageContent>
            </Message>
          ))}
        </div>
        <section className="mt-12 space-y-3 border-t border-border pt-8 text-center">
          <h2 className="text-lg font-semibold">{share.page.inviteTitle}</h2>
          <p className="text-sm text-muted-foreground">{share.page.inviteBody}</p>
          {tryIt}
        </section>
        <footer className="mt-10 space-y-2 pb-[env(safe-area-inset-bottom)] text-center text-xs text-muted-foreground">
          <p>{chat.disclaimer}</p>
          <p>{app.unofficial}</p>
        </footer>
      </main>
    </div>
  );
}

function CitedSources({ sources, language }: { sources: SharedMessage["sources"]; language: TextLanguage }) {
  const t = UI_TEXT[language].sources;
  return (
    <details className="mt-3">
      <summary className="w-fit cursor-pointer py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
        {sources.length} {sources.length === 1 ? t.citedLabelOne : t.citedLabel}
      </summary>
      <ul className="mt-2 space-y-2 text-sm">
        {sources.map(({ n, source, title, detail, url }) => (
          <li key={n} className="flex gap-2">
            <span className="shrink-0 text-muted-foreground tabular-nums">[{n}]</span>
            <div className="min-w-0 break-words">
              {url ? (
                <a href={url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                  {title || sourceLabel(source, language)}
                </a>
              ) : (
                title || sourceLabel(source, language)
              )}
              <p className="text-xs text-muted-foreground">
                {[title && sourceLabel(source, language), detail].filter(Boolean).join(" · ")}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
