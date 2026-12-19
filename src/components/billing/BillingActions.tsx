"use client";

import { useState } from "react";
import { CreditCardIcon, ExternalLinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/components/chat/language-context";
import { PRO_PRICE_CENTS, type BillingPeriod } from "@/lib/billing/prices";
import { UI_LANGUAGE_BCP47 } from "@/lib/types";

type BillingActionsProps = {
  isPro: boolean;
  /** The website checkout is not set up. */
  disabled: boolean;
  labels: {
    unavailable: string;
    manageSubscription: string;
    upgradeToPro: string;
    billingPeriod: string;
    monthly: string;
    annual: string;
    vatIncluded: string;
    openError: string;
  };
};

export function BillingActions({ isPro, disabled, labels }: BillingActionsProps) {
  const { language } = useLanguage();
  const [period, setPeriod] = useState<BillingPeriod>("month");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  // Both pages are Stripe's: the route returns the address to open.
  const open = async (page: "checkout" | "portal", body: object = {}) => {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/billing/stripe/${page}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      // Already subscribed (paid in another tab, say): show it.
      if (response.status === 409) return window.location.reload();
      if (!response.ok) throw new Error(String(response.status));
      window.location.assign((await response.json()).url);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  if (disabled) {
    return (
      <Button variant="outline" disabled>
        <CreditCardIcon />
        {labels.unavailable}
      </Button>
    );
  }

  const error = failed && (
    <p role="alert" className="w-full text-right text-xs text-destructive">
      {labels.openError}
    </p>
  );

  if (isPro) {
    return (
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={pending} onClick={() => open("portal")}>
          <CreditCardIcon />
          {labels.manageSubscription}
        </Button>
        {error}
      </div>
    );
  }

  const price = (value: BillingPeriod) =>
    new Intl.NumberFormat(UI_LANGUAGE_BCP47[language], {
      style: "currency",
      currency: "EUR",
    }).format(PRO_PRICE_CENTS[value] / 100);

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <div
        className="flex rounded-lg border border-border bg-background p-0.5"
        role="group"
        aria-label={labels.billingPeriod}
      >
        {(["month", "year"] as const).map((value) => {
          const selected = period === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={selected}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                selected
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => setPeriod(value)}
            >
              {value === "month" ? labels.monthly : labels.annual} · {price(value)}
            </button>
          );
        })}
      </div>
      <Button disabled={pending} onClick={() => open("checkout", { period })}>
        <ExternalLinkIcon />
        {labels.upgradeToPro}
      </Button>
      <p className="w-full text-right text-xs text-muted-foreground">{labels.vatIncluded}</p>
      {error}
    </div>
  );
}
