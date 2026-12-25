// The rules in force: those in the code, with what the owner changed or added in the admin app
// (table `guardrails`; no row means the rule in the code). Server only.
import { eq } from "drizzle-orm";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { guardrails } from "@/lib/db/schema";
import { errorSummary } from "@/lib/safe-error";
import { GUARDRAILS, type Guardrail } from "./index";

// Every rule is in the prompt of every message, so all of them together must stay short.
const MAX_RULES = 10;
const id = z.string().regex(/^[a-z0-9-]+$/).max(60);
export const guardrailId = z.object({ id });
export const guardrailInput = z.object({
  id: id.optional(), // none: a new rule, its id is made from the title
  title: z.string().trim().max(60).regex(/[a-z0-9]/i),
  prompt: z.string().trim().min(1).max(5000),
});

type Row = typeof guardrails.$inferSelect;
export type ManagedGuardrail = Guardrail & {
  enabled: boolean;
  added: boolean; // by the owner: not in the code
  edited: boolean; // in the code, with another title or text
  updatedAt: Date | null;
};

/** Always in the same order, for the prompt cache: the code's, then the added ones by id. */
export function withRows(rows: Row[]): ManagedGuardrail[] {
  const inCode = GUARDRAILS.map((rule) => {
    const row = rows.find((row) => row.id === rule.id);
    const title = row?.title ?? rule.title;
    const prompt = row?.prompt ?? rule.prompt;
    const edited = title !== rule.title || prompt !== rule.prompt;
    return { id: rule.id, title, prompt, enabled: row?.enabled ?? true, added: false, edited, updatedAt: row?.updatedAt ?? null };
  });
  const added = rows
    .filter((row) => !GUARDRAILS.some((rule) => rule.id === row.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    // Without a text it was only the switch of a rule that has since left the code.
    .flatMap(({ title, prompt, ...row }) => (title && prompt ? [{ ...row, title, prompt, added: true, edited: false }] : []));
  return [...inCode, ...added];
}

export const listGuardrails = async () => withRows(await getDb().select().from(guardrails));

// ---------- for the chat ----------

const KEPT_MS = 60_000;
const TIMEOUT_MS = 1000;
let active: Guardrail[] = GUARDRAILS;
let activeSince = 0; // when the read that gave them began
let readAgainAt = 0;
let reading: Promise<unknown> | undefined;

/**
 * The rules to put in a prompt, read at most once a minute. Never throws: when the database
 * fails or is slow they are the last ones read, or those in the code.
 */
export async function activeGuardrails(): Promise<Guardrail[]> {
  if (Date.now() >= readAgainAt) {
    const began = Date.now();
    readAgainAt = began + KEPT_MS;
    const read = listGuardrails().then(
      (rules) => {
        if (began < activeSince) return; // slow: a later read has already given newer ones
        activeSince = began;
        active = rules.filter((rule) => rule.enabled);
      },
      (error) => console.error("[guardrails] not read, the last ones stay", errorSummary(error))
    );
    let timer: NodeJS.Timeout;
    const timeout = new Promise((resolve) => (timer = setTimeout(resolve, TIMEOUT_MS)));
    reading = Promise.race([read, timeout]).finally(() => clearTimeout(timer));
  }
  await reading;
  return active;
}

// ---------- for the admin app ----------

const notFound = () => new APIError("NOT_FOUND", { code: "GUARDRAIL_NOT_FOUND", message: "No such rule" });

async function write(id: string, change: Partial<Row>) {
  const values = { ...change, updatedAt: new Date() };
  await getDb().insert(guardrails).values({ id, ...values }).onConflictDoUpdate({ target: guardrails.id, set: values });
  return { id };
}

/**
 * A new text leaves a rule on or off as it was; a new rule is on. What is the same as in the
 * code is not stored, so a later change in the code still arrives.
 */
export async function saveGuardrail({ id, title, prompt }: z.infer<typeof guardrailInput>) {
  const rules = await listGuardrails();
  if (id) {
    if (!rules.some((rule) => rule.id === id)) throw notFound();
    const inCode = GUARDRAILS.find((rule) => rule.id === id);
    return write(id, { title: title === inCode?.title ? null : title, prompt: prompt === inCode?.prompt ? null : prompt });
  }
  const newId = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (rules.some((rule) => rule.id === newId)) {
    throw new APIError("BAD_REQUEST", { code: "GUARDRAIL_EXISTS", message: "There is already a rule with this title" });
  }
  if (rules.length >= MAX_RULES) {
    throw new APIError("BAD_REQUEST", { code: "TOO_MANY_GUARDRAILS", message: `At most ${MAX_RULES} rules` });
  }
  // `enabled` too: a rule that has left the code can have left its row here, switched off.
  return write(newId, { title, prompt, enabled: true });
}

export async function switchGuardrail(id: string, enabled: boolean) {
  if (!(await listGuardrails()).some((rule) => rule.id === id)) throw notFound();
  return write(id, { enabled });
}

/** Without its row an added rule is gone, and one in the code is back as it was, and on. */
export async function dropGuardrail(id: string, added: boolean) {
  if (!(await listGuardrails()).some((rule) => rule.id === id && rule.added === added)) throw notFound();
  await getDb().delete(guardrails).where(eq(guardrails.id, id));
  return { id };
}
