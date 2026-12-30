"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { DownloadIcon, ShareIcon, XIcon } from "lucide-react";
import { pickLanguage } from "@/components/chat/i18n";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISSED_KEY = "pwa-install-dismissed";

// Rendered from the root layout, outside LanguageProvider, so it reads the
// stored UI language directly (same key and device default as the provider).
const COPY = {
  ita: { title: "Installa ChatLDS", tap: "Tocca", share: "Condividi e poi", addHome: "Aggiungi alla schermata Home", quick: "Accesso rapido dalla home", install: "Installa", close: "Chiudi" },
  eng: { title: "Install ChatLDS", tap: "Tap", share: "Share, then", addHome: "Add to Home Screen", quick: "Quick access from your home screen", install: "Install", close: "Close" },
  spa: { title: "Instala ChatLDS", tap: "Toca", share: "Compartir y luego", addHome: "Agregar a inicio", quick: "Acceso rápido desde tu pantalla de inicio", install: "Instalar", close: "Cerrar" },
};

function readCopy() {
  try {
    const lang = localStorage.getItem("chat:language") ?? pickLanguage(navigator.languages);
    return lang in COPY ? COPY[lang as keyof typeof COPY] : COPY.eng;
  } catch {
    return COPY.ita;
  }
}

export function InstallPrompt() {
  const pathname = usePathname();
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isIOS, setIsIOS] = useState(false);
  const [visible, setVisible] = useState(false);
  const [copy, setCopy] = useState(COPY.ita);

  // Nothing renders until `visible`, so copy and platform are set alongside it.
  useEffect(() => {
    // Installed already: never show.
    if (window.matchMedia("(display-mode: standalone)").matches) return;
    if (sessionStorage.getItem(DISMISSED_KEY)) return;
    const mountCopy = readCopy();

    // Detect iOS (Safari — no beforeinstallprompt support)
    const ios =
      /iPad|iPhone|iPod/.test(navigator.userAgent) &&
      !(window as unknown as Record<string, unknown>).MSStream;

    if (ios) {
      // Show instructions banner on iOS after a short delay
      const timer = setTimeout(() => {
        setCopy(mountCopy);
        setIsIOS(true);
        setVisible(true);
      }, 2000);
      return () => clearTimeout(timer);
    }

    // Android/Chrome — listen for the native install prompt
    function handleBeforeInstall(e: Event) {
      e.preventDefault();
      setCopy(mountCopy);
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      setVisible(true);
    }

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    return () =>
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
  }, []);

  const handleInstall = useCallback(async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") {
      setVisible(false);
    }
    setDeferredPrompt(null);
  }, [deferredPrompt]);

  const handleDismiss = useCallback(() => {
    setVisible(false);
    setDeferredPrompt(null);
    sessionStorage.setItem(DISMISSED_KEY, "1");
  }, []);

  // On /novita it would cover the page title.
  if (!visible || pathname === "/novita") return null;

  // iOS: show manual instructions
  if (isIOS) {
    return (
      <div className="fixed top-[calc(env(safe-area-inset-top)+3.75rem)] left-4 right-4 z-50 mx-auto max-w-md animate-in slide-in-from-top-4 fade-in duration-300">
        <div className="flex items-start gap-3 rounded-xl border border-border/60 bg-card/95 p-3 shadow-lg backdrop-blur-sm">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
            <DownloadIcon size={18} />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-foreground">
              {copy.title}
            </p>
            <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
              {copy.tap}{" "}
              <ShareIcon size={12} className="inline-block align-text-bottom text-indigo-400" />{" "}
              {copy.share}{" "}
              <span className="font-medium text-foreground">
                &ldquo;{copy.addHome}&rdquo;
              </span>
            </p>
          </div>
          <button
            onClick={handleDismiss}
            className="-m-1.5 shrink-0 rounded-md p-2.5 text-muted-foreground hover:text-foreground transition-colors"
            aria-label={copy.close}
          >
            <XIcon size={14} />
          </button>
        </div>
      </div>
    );
  }

  // Android/Chrome: native install button
  return (
    <div className="fixed top-[calc(env(safe-area-inset-top)+3.75rem)] left-4 right-4 z-50 mx-auto max-w-md animate-in slide-in-from-top-4 fade-in duration-300 md:left-auto md:right-6 md:max-w-sm">
      <div className="flex items-center gap-3 rounded-xl border border-border/60 bg-card/95 p-3 shadow-lg backdrop-blur-sm">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
          <DownloadIcon size={18} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-foreground">{copy.title}</p>
          <p className="text-xs text-muted-foreground truncate">
            {copy.quick}
          </p>
        </div>
        <button
          onClick={handleInstall}
          className="shrink-0 rounded-lg bg-indigo-500/20 px-3 py-1.5 text-xs font-medium text-indigo-300 transition-colors hover:bg-indigo-500/30"
        >
          {copy.install}
        </button>
        <button
          onClick={handleDismiss}
          className="-m-1.5 shrink-0 rounded-md p-2.5 text-muted-foreground hover:text-foreground transition-colors"
          aria-label={copy.close}
        >
          <XIcon size={14} />
        </button>
      </div>
    </div>
  );
}
