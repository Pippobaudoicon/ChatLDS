import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronUpIcon } from "lucide-react";
import { passageLabels } from "@/lib/passage-label";
import { UI_LANGUAGE_BCP47, type ManualWeek, type UiLanguage } from "@/lib/types";
import { cn } from "@/lib/utils";
import { formatText, uiText } from "./i18n";

const EASE = "duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none";

/**
 * "Come, Follow Me" in the empty chat: a thin tab behind the top edge of the composer, which grows upwards into a
 * panel with the weeks of the year. It takes no room in the page, so nothing moves when it appears; the home fades
 * while `data-study` is "open" (ChatInterface). Without the endpoint there is no tab.
 */
export function StudyTab({
  language,
  hidden,
  onSelect,
}: {
  language: UiLanguage;
  hidden: boolean;
  onSelect: (question: string) => void;
}) {
  const text = uiText(language).study;
  const [manual, setManual] = useState<{ weeks: ManualWeek[]; language: UiLanguage; current: number } | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  if (hidden && open) setOpen(false);
  const panelId = useId();
  const tabRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const day = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, on the user's clock
    fetch(`/api/study-lessons?language=${language}&day=${day}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const { weeks } = (await response.json()) as { weeks: ManualWeek[] };
        setManual({ weeks, language, current: weeks.findLastIndex(({ startDate }) => startDate <= day) });
      })
      .catch(() => {}); // no tab: the chat works the same without it
    return () => controller.abort();
  }, [language]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (panelRef.current?.contains(document.activeElement)) tabRef.current?.focus();
      setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (manual?.language !== language) return null;
  const { weeks, current } = manual;
  const index = picked ?? current;
  const { dates, title, passage } = weeks[index];

  return (
    <section
      aria-label={text.title}
      data-study={open ? "open" : "closed"}
      className={cn(
        "absolute inset-x-5.5 bottom-full -mb-6 rounded-t-[18px] border border-b-0 border-border bg-sidebar pb-6 transition-[translate,opacity,visibility] dark:bg-muted starting:translate-y-8 starting:opacity-0",
        EASE,
        hidden && "invisible translate-y-8 opacity-0"
      )}
    >
      <button
        ref={tabRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={(event) => {
          event.currentTarget.focus(); // Safari doesn't by itself: the phone's keyboard would stay up
          setOpen(!open);
        }}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-t-[17px] px-3.5 py-1.5 text-left text-[13px] leading-5 text-muted-foreground outline-none transition-[padding] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          EASE,
          open && "px-5 pt-3.5 pb-2"
        )}
      >
        <span className="shrink-0 font-medium text-foreground">{text.title}</span>
        <TabPassage passage={weeks[current].passage} className={cn("transition-opacity", EASE, open && "opacity-0")} />
        <ChevronUpIcon aria-hidden className={cn("size-4 shrink-0 transition-transform", EASE, open && "rotate-180")} />
      </button>

      <div
        id={panelId}
        ref={panelRef}
        className={cn(
          "grid transition-[grid-template-rows,visibility]",
          EASE,
          open ? "grid-rows-[1fr]" : "invisible grid-rows-[0fr]"
        )}
      >
        <div className="max-h-[calc(100dvh-16rem)] min-h-0 overflow-y-auto [scrollbar-width:none]!">
          <div className="px-5 pt-1.5 pb-5">
            <p className="text-sm text-muted-foreground">{index === current ? text.thisWeek : dates}</p>
            {/* Room for the longest titles, so that the panel stays still while the ruler is dragged. */}
            <div className="mt-2 flex min-h-30 items-end md:min-h-18">
              <h2
                className={cn(
                  "text-balance font-brand tracking-[-0.025em] text-foreground",
                  title.length > 36 ? "text-[27px]/[1.1] md:text-[32px]/[1.1]" : "text-4xl/[1.1] md:text-[40px]/[1.1]"
                )}
              >
                {title}
              </h2>
            </div>
            <p className="mt-3 min-h-12 font-medium text-foreground md:min-h-6">
              {passage.replace(/ (?=\d)/g, "\u00a0").replaceAll("–", "\u2060–\u2060")}
            </p>

            <div className="relative mt-4 h-16 rounded-sm outline-ring outline-offset-4 has-focus-visible:outline-2">
              {weeks.map(({ startDate }, i) => {
                const sunday = new Date(Date.parse(startDate) + 6 * 86_400_000);
                const isMonthLabel = sunday.getUTCDate() <= 7 && sunday.getUTCMonth() % 2 === 0;
                return (
                  <div
                    key={startDate}
                    aria-hidden
                    className="absolute inset-y-0"
                    style={{ left: `${((i + 0.5) / weeks.length) * 100}%` }}
                  >
                    <span
                      className={cn(
                        "absolute bottom-5.5 h-3.5 w-px bg-muted-foreground/55 transition-[height] duration-150 motion-reduce:transition-none",
                        Math.abs(i - index) === 1 && "h-6 bg-muted-foreground/80",
                        i === index && "h-10.5 w-0.5 bg-[#7d3a9b] dark:bg-[#d0a4e4]"
                      )}
                    />
                    {isMonthLabel && (
                      <span className="absolute bottom-0 text-[11px] leading-4 text-muted-foreground">
                        {sunday.toLocaleDateString(UI_LANGUAGE_BCP47[language], { month: "short", timeZone: "UTC" })}
                      </span>
                    )}
                  </div>
                );
              })}
              <input
                type="range"
                min={0}
                max={weeks.length - 1}
                value={index}
                onChange={(event) => setPicked(Number(event.currentTarget.value))}
                aria-label={text.slider}
                aria-valuetext={`${dates}, ${title}, ${passage}`}
                className="absolute inset-0 m-0 size-full cursor-ew-resize touch-pan-y opacity-0"
              />
            </div>

            <p className="mt-4 leading-8 text-muted-foreground md:leading-7">
              {text.choices.map(({ before, label, question }) => (
                <span key={label}>
                  {before}
                  <button
                    type="button"
                    onClick={() => onSelect(formatText(question, { dates, passage }))}
                    className="whitespace-nowrap rounded-sm text-foreground underline decoration-muted-foreground underline-offset-4 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {label}
                  </button>
                </span>
              ))}
              .
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The passage of the week, cut between books to the room there is ("Matteo 21–23 +3"); whole for screen readers. */
function TabPassage({ passage, className }: { passage: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(() => {
      for (const label of passageLabels(passage)) {
        element.textContent = label;
        if (element.scrollWidth <= element.clientWidth) break;
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [passage]);
  return (
    <>
      <span ref={ref} aria-hidden className={cn("min-w-0 flex-1 truncate text-right", className)} />
      <span className="sr-only">{passage}</span>
    </>
  );
}
