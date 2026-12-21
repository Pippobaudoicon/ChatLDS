import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { headers } from "next/headers";
import { AuthForm, type AuthMode } from "@/components/auth/AuthForm";
import { TwoFactorForm } from "@/components/auth/TwoFactorForm";
import { pickLanguage, UI_TEXT, type TextLanguage } from "@/components/chat/i18n";
import { cn } from "@/lib/utils";

const ENTER =
  "animate-in fade-in slide-in-from-bottom-4 duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] fill-mode-both motion-reduce:animate-none";

const LINK = "font-medium text-foreground underline-offset-4 hover:underline hover:text-foreground";

// There's no language picker before sign-in, so auth follows the device.
export async function deviceLanguage(): Promise<TextLanguage> {
  const header = (await headers()).get("accept-language") ?? "";
  return pickLanguage(header.split(",").map((tag) => tag.split(";")[0]));
}

function BrandMark({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      {/* White mark: the purple/teal colour mark disappears on dark surfaces. */}
      <Image src="/icons/logo-mark-white.png" alt="" width={28} height={28} unoptimized />
      <span className="font-brand text-lg font-semibold tracking-[-0.025em]">ChatLDS</span>
    </div>
  );
}

// Deterministic 0..1 per index so server and client render the same durations.
const jitter = (i: number) => {
  const v = Math.sin(i + 1) * 10_000;
  return v - Math.floor(v);
};

// Adapted from hirael login-03's FloatingPaths, with CSS dash animation instead
// of the motion library, stroked in a blue→purple gradient.
function FlowingLines() {
  const paths = [1, -1].flatMap((position) =>
    Array.from({ length: 36 }, (_, i) => ({
      key: `${position}-${i}`,
      i,
      d: `M-${380 - i * 5 * position} -${189 + i * 6}C-${380 - i * 5 * position} -${189 + i * 6} -${312 - i * 5 * position} ${216 - i * 6} ${152 - i * 5 * position} ${343 - i * 6}C${616 - i * 5 * position} ${470 - i * 6} ${684 - i * 5 * position} ${875 - i * 6} ${684 - i * 5 * position} ${875 - i * 6}`,
    }))
  );
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full"
      fill="none"
      viewBox="0 0 696 316"
    >
      <defs>
        <linearGradient id="auth-lines" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="oklch(0.68 0.09 230)" />
          <stop offset="100%" stopColor="oklch(0.62 0.16 315)" />
        </linearGradient>
      </defs>
      {paths.map(({ key, i, d }) => (
        <path
          key={key}
          d={d}
          pathLength={1}
          stroke="url(#auth-lines)"
          strokeOpacity={0.1 + i * 0.03}
          strokeWidth={0.5 + i * 0.03}
          strokeDasharray="0.4 0.6"
          className="opacity-60 motion-safe:animate-[auth-line-flow_linear_infinite]"
          style={{ animationDuration: `${20 + jitter(i) * 10}s` }}
        />
      ))}
    </svg>
  );
}

export async function AuthShell({ twoFactorEnabled, ...form }: {
  mode: AuthMode | "two-factor";
  /** Only for "two-factor": the admin has already scanned the code. */
  twoFactorEnabled?: boolean;
  redirectTo: string;
  initialEmail?: string;
  initialError?: boolean;
}) {
  const { auth: t, app } = UI_TEXT[await deviceLanguage()];
  // <html>/<body> are overflow-hidden for the app shell, so the auth page
  // scrolls inside its own viewport-height container (long sign-up on phones).
  return (
    <main className="h-dvh overflow-y-auto">
      <section className="relative flex min-h-full flex-col bg-background lg:grid lg:grid-cols-2">
        <aside className="relative hidden flex-col overflow-hidden border-e border-border bg-card p-10 lg:flex">
          <FlowingLines />
          <div
            aria-hidden
            className="absolute inset-0 bg-linear-to-b from-transparent via-transparent to-background"
          />
          <BrandMark className={cn(ENTER, "relative z-10")} />
          <figure
            style={{ animationDelay: "240ms" }}
            className={cn(ENTER, "relative z-10 mt-auto flex flex-col gap-3")}
          >
            <blockquote className="font-serif text-2xl leading-[1.25] tracking-tight md:text-3xl">
              {t.quote}
              <span className="italic">{t.quoteEmphasis}</span>.
            </blockquote>
            <figcaption className="text-xs uppercase tracking-wide text-muted-foreground">
              {t.quoteSource}
            </figcaption>
          </figure>
        </aside>

        <div className="relative flex flex-1 flex-col justify-center px-6 pt-[max(2.5rem,env(safe-area-inset-top))] pb-10 sm:px-8 lg:py-8">
          <div className="relative z-10 mx-auto w-full space-y-5 sm:max-w-sm">
            <BrandMark className={cn(ENTER, "lg:hidden")} />
            <div className="animate-in fade-in duration-300 motion-reduce:animate-none">
              {form.mode === "two-factor" ? (
                <TwoFactorForm t={t} enabled={!!twoFactorEnabled} redirectTo={form.redirectTo} />
              ) : (
                <AuthForm t={t} {...form} mode={form.mode} />
              )}
            </div>
            {/* Guests chat quota-limited without an account; the proxy moves
                their chats over if they sign up later (src/proxy.ts). */}
            {form.mode !== "two-factor" && (
            <div className="space-y-1 border-t border-border pt-4">
              <Link
                href="/chat"
                className="group flex h-10 w-full items-center justify-center gap-1.5 rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {t.guest}
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
              <p className="text-center text-xs text-muted-foreground">
                {t.guestNote}
              </p>
            </div>
            )}
            <p className="text-xs text-muted-foreground">
              {t.privacyBefore}
              <Link href="/privacy-policy" className={LINK}>
                {t.privacyLink}
              </Link>
              {t.privacyAfter}
            </p>
            <p className="text-xs text-muted-foreground/70">{app.unofficial}</p>
          </div>
        </div>
      </section>
    </main>
  );
}
