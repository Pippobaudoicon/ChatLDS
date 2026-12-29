export type BillingUsageKind = "chat" | "search";

export type BillingUsageSnapshot = {
  kind: BillingUsageKind;
  used: number;
  limit: number;
  remaining: number;
  percentUsed: number;
  window: string;
  resetAt: number | null;
  available: boolean;
};

export type BillingUsageSummary = {
  chat: BillingUsageSnapshot;
  search: BillingUsageSnapshot;
};

const DEFAULT_WINDOW_MS = 60 * 60 * 1000;

export function getWindowMs(windowValue: string): number {
  const match = windowValue.trim().toLowerCase().match(/^(\d+)\s*(ms|s|m|h|d)$/);
  if (!match) return DEFAULT_WINDOW_MS;

  const value = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_WINDOW_MS;

  if (unit === "ms") return value;
  if (unit === "s") return value * 1000;
  if (unit === "m") return value * 60 * 1000;
  if (unit === "h") return value * 60 * 60 * 1000;
  return value * 24 * 60 * 60 * 1000;
}
