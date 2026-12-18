/**
 * ChatLDS Pro on the website, VAT included, in euro cents. Shown on /billing and
 * sent to Stripe as they are, so the two can't differ. Google Play has its own
 * prices in Play Console (€1.99 / €18.99).
 */
export const PRO_PRICE_CENTS = { month: 199, year: 1899 } as const;

export type BillingPeriod = keyof typeof PRO_PRICE_CENTS;
