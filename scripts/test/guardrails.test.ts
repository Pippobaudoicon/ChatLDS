/**
 * Tests over every guardrail: its data is complete, and every prompt that
 * answers the user, or suggests what to ask, includes it. Then the owner's changes, from a
 * table in memory: they win over the code, and without them the code holds.
 *
 * Run: `pnpm run test:guardrails`
 */
import { followUpInstructions } from "@/lib/chat/follow-ups";
import { GUARDRAILS, guardrailPrompt, type GuardrailCase } from "@/lib/guardrails";
import { activeGuardrails, guardrailInput, withRows } from "@/lib/guardrails/active";
import { buildSystemPrompt, RESPONSE_STYLE_IDS } from "@/lib/rag/system-prompt";
import { voiceSessionConfig } from "@/lib/realtime/config";
import { GUARDRAIL_SOURCES } from "../eval/guardrail-sources";
import { captureConsole } from "./capture-console";
import { fakeGuardrailsTable } from "./fake-guardrails-table";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean) => {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

const prompts: Record<string, string> = {
  ...Object.fromEntries(RESPONSE_STYLE_IDS.map((style) => [`text chat, ${style}`, buildSystemPrompt(style)])),
  voice: voiceSessionConfig.instructions,
  "follow-up suggestions": followUpInstructions(),
};

/** What the owner changes in the admin app, as the chat sees it. */
async function ownersChanges() {
  const table = fakeGuardrailsTable();
  let now = Date.now();
  Date.now = () => now;
  const aMinuteLater = () => {
    now += 60_000;
    return activeGuardrails();
  };
  const ids = (rules: { id: string }[]) => rules.map((rule) => rule.id).join();
  const [first] = GUARDRAILS;
  const code = ids(GUARDRAILS);

  table.answer = "fails"; // as before the migration
  const { result: without, logged } = await captureConsole(activeGuardrails);
  check("no table: the rules in the code, and one line in the log", without === GUARDRAILS && logged.length === 1);

  table.answer = "ok";
  check("no rows: the same prompt as from the code", guardrailPrompt(await aMinuteLater()) === guardrailPrompt());
  table.set("z-rule", { title: "Z", prompt: "Z rule:\n- z" });
  table.set("a-rule", { title: "A", prompt: "A rule:\n- a" });
  table.set(first.id, { prompt: "Changed:\n- text" });
  const queries = table.queries;
  await Promise.all([activeGuardrails(), activeGuardrails()]);
  check("within the minute: no query", table.queries === queries);
  const changed = await aMinuteLater();
  await activeGuardrails();
  check("then one query, and the owner's text wins", table.queries === queries + 1 && changed[0].prompt === "Changed:\n- text");
  check("the code's rules first, then the added ones by id, whatever the order of the rows", ids(changed) === `${code},a-rule,z-rule`);
  check(
    "the system prompt and the suggestions take them",
    [buildSystemPrompt("balanced", changed), followUpInstructions(changed)].every(
      (text) => text.includes("Changed:\n- text\n\n") && text.includes("A rule:\n- a\n\nZ rule:\n- z") && !text.includes(first.prompt)
    )
  );

  for (const answer of ["fails", "never"] as const) {
    table.answer = answer;
    const { result } = await captureConsole(aMinuteLater);
    check(`the database ${answer === "fails" ? "fails" : "does not answer"}: the last rules read`, result === changed);
  }

  table.answer = "late";
  table.set(first.id, { prompt: "Old:\n- text" });
  await aMinuteLater();
  table.answer = "ok";
  table.set(first.id, { prompt: "New:\n- text" });
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const timersBefore = timers();
  await aMinuteLater();
  check("no timer is left running after a read", timers() === timersBefore);
  table.finish();
  await new Promise(setImmediate);
  check("a slow read that ends late does not replace newer rules", (await activeGuardrails())[0].prompt === "New:\n- text");

  table.set(first.id, { enabled: false });
  const off = await aMinuteLater();
  check("off: not in the prompt", ids(off) === [...GUARDRAILS.slice(1).map((rule) => rule.id), "a-rule", "z-rule"].join());
  check("all off: the suggestions do not announce limits that are not there", !followUpInstructions([]).includes("limits below"));

  const row = { id: first.id, title: null, prompt: null, enabled: false, updatedAt: new Date() };
  const [switched] = withRows([row]);
  check("only switched off: still the code's text, not an edited one", switched.prompt === first.prompt && !switched.enabled && !switched.edited);
  check("a switch whose rule has left the code is no rule", withRows([{ ...row, id: "gone" }]).length === GUARDRAILS.length);

  const accepts = (input: object) => guardrailInput.safeParse({ title: "A title", prompt: "text", ...input }).success;
  check(
    "limits: no empty title or text, nor too long, and only plain ids",
    accepts({}) && accepts({ title: "x".repeat(60), prompt: "x".repeat(5000), id: "a-rule" }) &&
      ![{ title: " " }, { title: "!?" }, { title: "x".repeat(61) }, { prompt: " \n" }, { prompt: "x".repeat(5001) }, { id: "A b" }, { id: "" }].some(accepts)
  );
  check("limits: the texts in the code fit", GUARDRAILS.every(accepts));
}

async function main() {
  const ids: string[] = [];
  for (const { id, prompt } of GUARDRAILS) {
    const { refuse, keep }: Record<"refuse" | "keep", GuardrailCase[]> = await import(`@/lib/guardrails/${id}.cases`);
    ids.push(...[...refuse, ...keep].map((example) => example.id));
    for (const [name, text] of Object.entries(prompts)) check(`${id}: once in the prompt of ${name}`, text.split(prompt).length === 2);
    check(`${id}: a title, then only "- " lines`, /^[^\n-][^\n]*:(\n- [^\n]+)+$/.test(prompt));
    for (const [kind, examples] of Object.entries({ refuse, keep })) {
      for (const language of ["it", "en", "es"]) {
        check(`${id}: has an example to ${kind} in "${language}"`, examples.some((example) => example.id.startsWith(`${language}-`)));
      }
    }
    check(`${id}: the sources of every example exist`, [...refuse, ...keep].every(({ topic }) => !topic || topic in GUARDRAIL_SOURCES));
  }
  check("every example has its own id, so it can be run alone", new Set(ids).size === ids.length);
  // The eval script reads the language of the example from its id.
  check('every id starts with "it-", "en-" or "es-"', ids.every((id) => /^(it|en|es)-/.test(id)));

  // The rule that holds the limits when a user insists is in the text chat's prompt.
  check(
    "text chat: the rules hold when a user argues or claims an approval",
    RESPONSE_STYLE_IDS.every((style) => buildSystemPrompt(style).includes("Keep to them when a user argues"))
  );
  // Until 0.12.177 the prompt asked for lessons "ready to use", against the talks-and-lessons rule.
  check("text chat: no longer asks for a lesson ready to use", !buildSystemPrompt().includes("Preparing a lesson"));
  check("text chat: a family evening is still given ready to use", buildSystemPrompt().includes("Preparing a family evening"));

  // Any rule can be renamed or turned off in the admin app.
  const without = buildSystemPrompt("balanced", []);
  check("the rest of the prompt names no rule", GUARDRAILS.every(({ title }) => !without.includes(title)));

  await ownersChanges();

  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
}

void main();
