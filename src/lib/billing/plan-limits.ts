// The numbers of each plan, which the owner changes in the admin app (table `plan_limits`; no row, or
// no database, means the ones here). Server only.
import { z } from "zod";
import { getDb } from "@/lib/db";
import { planLimits as table } from "@/lib/db/schema";
import { errorSummary } from "@/lib/safe-error";

/** Chat messages and searches per RATE_LIMIT_WINDOW, and the most sources one answer may use. */
const IN_CODE = {
  guest: { chatRequests: 5, searchRequests: 60 },
  free: { chatRequests: 40, searchRequests: 60, maxSources: 10 },
  pro: { chatRequests: 200, searchRequests: 300, maxSources: 30 },
};
type Plan = keyof typeof IN_CODE;
type Limits = typeof IN_CODE.free;

function withRows(rows: (typeof table.$inferSelect)[]): Record<Plan, Limits> {
  const row = (plan: Plan) => rows.find((row) => row.plan === plan);
  const requests = (plan: Plan) => {
    const { chatRequests, searchRequests } = row(plan) ?? IN_CODE[plan];
    return { chatRequests, searchRequests };
  };
  const maxSources = (plan: "free" | "pro") => row(plan)?.maxSources ?? IN_CODE[plan].maxSources;
  return {
    guest: { ...requests("guest"), maxSources: maxSources("free") }, // guests follow Free
    free: { ...requests("free"), maxSources: maxSources("free") },
    pro: { ...requests("pro"), maxSources: maxSources("pro") },
  };
}

const readPlanLimits = async () => withRows(await getDb().select().from(table));

// ---------- for the site ----------

const KEPT_MS = 60_000;
const TIMEOUT_MS = 1000;
let current = withRows([]);
let readAgainAt = 0;
let reading: Promise<unknown> | undefined;

/**
 * The numbers in force, read at most once a minute. Never throws: when the database fails or is
 * slow they are the last ones read, or those in the code.
 */
export async function planLimits() {
  if (Date.now() >= readAgainAt) {
    readAgainAt = Date.now() + KEPT_MS;
    const read = readPlanLimits().then(
      (limits) => (current = limits),
      (error) => console.error("[plan-limits] not read, the last ones stay", errorSummary(error))
    );
    let timer: NodeJS.Timeout;
    const timeout = new Promise((resolve) => (timer = setTimeout(resolve, TIMEOUT_MS)));
    reading = Promise.race([read, timeout]).finally(() => clearTimeout(timer));
  }
  await reading;
  return current;
}

// ---------- for the admin app ----------

const RANGES = {
  chatRequests: { min: 1, max: 5000 },
  searchRequests: { min: 1, max: 5000 },
  maxSources: { min: 1, max: 50 },
};
const within = ({ min, max }: { min: number; max: number }) => z.number().int().min(min).max(max).optional();

export const planLimitsInput = z
  .strictObject({
    plan: z.enum(["guest", "free", "pro"]),
    chatRequests: within(RANGES.chatRequests),
    searchRequests: within(RANGES.searchRequests),
    maxSources: within(RANGES.maxSources),
  })
  .refine((input) => Object.keys(input).length > 1, "Nothing to change")
  .refine((input) => input.plan !== "guest" || input.maxSources === undefined, "Guests have as many sources as Free");

/** Straight from the database: here a failure is an error, not the numbers in the code. */
export const listPlanLimits = async () => ({ limits: await readPlanLimits(), ranges: RANGES });

/** Changes only the numbers given. In force everywhere within a minute (KEPT_MS). */
export async function savePlanLimits({ plan, ...change }: z.infer<typeof planLimitsInput>) {
  const before = (await readPlanLimits())[plan];
  const after = { ...before, ...change };
  await getDb()
    .insert(table)
    .values({ plan, ...after, ...(plan === "guest" && { maxSources: null }) })
    .onConflictDoUpdate({ target: table.plan, set: change });
  return { plan, before, after };
}

/**
 * The log's `path` of a change, with what it did, as there is no other column for it:
 * `?plan=free&chatRequests=40>50` (old>new), or the usage that was cleared, `?chat=12&search=3`.
 */
export function pathWithChange(path: string, result: unknown) {
  const { plan, before, after, cleared } = result as Awaited<ReturnType<typeof savePlanLimits>> & {
    cleared?: Record<string, number>;
  };
  const changed = () =>
    (Object.keys(after) as (keyof Limits)[])
      .filter((name) => after[name] !== before[name])
      .map((name) => [name, `${before[name]}>${after[name]}`]);
  const values = cleared ? Object.entries(cleared) : [["plan", plan], ...changed()];
  return `${path}?${values.map(([name, value]) => `${name}=${value}`).join("&")}`;
}
