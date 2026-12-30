"use client";

import { useEffect } from "react";
import { uiText } from "@/components/chat/i18n";
import { useLanguage } from "@/components/chat/language-context";
import { markNewsSeen } from "@/components/news/unseen-news";
import { UI_LANGUAGE_BCP47 } from "@/lib/types";
import { WHATS_NEW, type WhatsNewItem } from "@/lib/whats-new";
import { cn } from "@/lib/utils";

const byMonth = new Map<string, WhatsNewItem[]>();
for (const item of WHATS_NEW) {
  const month = item.date.slice(0, 7);
  byMonth.set(month, [...(byMonth.get(month) ?? []), item]);
}

export function NewsPageClient() {
  const { language } = useLanguage();
  const t = uiText(language).news;
  const textLanguage = language === "ita" || language === "spa" ? language : "eng";
  const locale = UI_LANGUAGE_BCP47[language];
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
  const monthName = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });

  useEffect(markNewsSeen, []);

  return (
    <div tabIndex={0} className="h-full overflow-y-auto bg-background">
      <div className="mx-auto w-full max-w-2xl px-5 py-6 md:px-8">
        <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t.subtitle}</p>
        {[...byMonth].map(([month, items]) => (
          <section key={month} className="mt-6">
            <h2 className="text-xs font-semibold text-muted-foreground first-letter:uppercase">
              {monthName.format(new Date(`${month}-01`))}
            </h2>
            <ul>
              {items.map(({ id, date, on, web, app, ...text }) => (
                <li key={id} className="grid grid-cols-[3.5rem_1fr] gap-x-3.5">
                  <time dateTime={date} className="pt-4 text-xs text-muted-foreground">
                    {day.format(new Date(date))}
                  </time>
                  <article className="relative border-l border-border pb-3 pl-5 pt-3.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "absolute -left-1 top-5 h-[7px] w-[7px] rounded-full",
                        id === WHATS_NEW[0].id ? "bg-purple-400" : "bg-muted-foreground"
                      )}
                    />
                    <h3 className="font-medium">{text[textLanguage].title}</h3>
                    <p className="mt-1 text-sm leading-6 text-muted-foreground">{text[textLanguage].body}</p>
                    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="rounded-full border border-border px-2 py-0.5">{t.on[on]}</span>
                      <span>
                        {[web && `${t.web} ${web}`, app && `${t.app} ${app}`].filter(Boolean).join(" · ")}
                      </span>
                    </p>
                  </article>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
