import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { deviceLanguage } from "@/components/auth/AuthShell";
import { UI_TEXT } from "@/components/chat/i18n";
import { Button } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  return { title: UI_TEXT[await deviceLanguage()].notFound.metaTitle };
}

// Unknown URLs, and notFound() anywhere (e.g. a chat that isn't yours).
export default async function NotFound() {
  const t = UI_TEXT[await deviceLanguage()].notFound;
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-6 px-6 py-16 text-center">
      <div className="flex items-center gap-2">
        <Image src="/icons/logo-mark-white.png" alt="" width={28} height={28} unoptimized />
        <span className="font-brand text-lg font-semibold tracking-[-0.025em]">ChatLDS</span>
      </div>
      <p className="font-brand text-6xl font-semibold tracking-tight text-muted-foreground">404</p>
      <div className="max-w-md space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
        <p className="text-muted-foreground">{t.body}</p>
      </div>
      <Button size="lg" className="px-4" render={<Link href="/chat" />} nativeButton={false}>
        {t.backToChat}
      </Button>
    </main>
  );
}
