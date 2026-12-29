// What each plan can do: the only place to change it. The numbers the owner changes in the admin
// app (messages, searches, sources per answer) are in plan-limits.ts.
import type { SubscriptionPlan } from "@/lib/billing/entitlements";
import { ALL_SOURCES, SUPER_SOURCES, type SourceType } from "@/lib/types";

export type Capabilities = {
  /** Collections the user can choose in chat and search. */
  chatSources: SourceType[];
  /** Collections added on their own to the weekly study. Not read yet. */
  studySources: SourceType[];
  /** The most excerpts the weekly study may add on its own, so they don't fill Free's 10 sources. Not read yet. */
  maxStudyExcerpts: number;
  /** Topic searches (`semantic_search`) in one answer. */
  retrievalCalls: number;
  /** Updating the memory by hand. */
  refreshMemory: boolean;
};

export const CAPABILITIES: Record<SubscriptionPlan, Capabilities> = {
  guest: {
    chatSources: ALL_SOURCES,
    studySources: [],
    maxStudyExcerpts: 0,
    retrievalCalls: 1,
    refreshMemory: false,
  },
  free: {
    chatSources: SUPER_SOURCES, // Super is open to Free for now; ALL_SOURCES keeps it for Pro
    studySources: [],
    maxStudyExcerpts: 0,
    retrievalCalls: 1,
    refreshMemory: false,
  },
  pro: {
    chatSources: SUPER_SOURCES,
    studySources: [],
    maxStudyExcerpts: 0,
    retrievalCalls: 2,
    refreshMemory: true,
  },
};
