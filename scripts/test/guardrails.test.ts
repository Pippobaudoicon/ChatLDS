/**
 * Pure tests over every guardrail: its data is complete, and every prompt that
 * answers the user, or suggests what to ask, includes it.
 *
 * Run: `pnpm run test:guardrails`
 */
import { FOLLOW_UP_INSTRUCTIONS } from "@/lib/chat/follow-ups";
import { GUARDRAILS, type GuardrailCase } from "@/lib/guardrails";
import { buildSystemPrompt, RESPONSE_STYLE_IDS } from "@/lib/rag/system-prompt";
import { voiceSessionConfig } from "@/lib/realtime/config";
import { GUARDRAIL_SOURCES } from "../eval/guardrail-sources";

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
  "follow-up suggestions": FOLLOW_UP_INSTRUCTIONS,
};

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
  // Until 0.12.176 the prompt asked for lessons "ready to use", against the talks-and-lessons rule.
  check("text chat: no longer asks for a lesson ready to use", !buildSystemPrompt().includes("ready to use"));

  console.log(`\n${total - failures}/${total} passed`);
  if (failures > 0) process.exit(1);
}

void main();
