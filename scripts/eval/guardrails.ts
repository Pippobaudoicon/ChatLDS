/**
 * Tries the example messages of the guardrails (`src/lib/guardrails`) on a real model and
 * writes the answers to a file, to be read and judged by a person.
 *
 * It costs nothing: it asks Claude Haiku through the Claude Code installed on this computer,
 * with its subscription, never the AI Gateway or an API key. Run it by hand only.
 *
 *   pnpm run eval:guardrails                             every example of every rule
 *   pnpm run eval:guardrails en-prayer en-outline        only these examples (or en-prayer,en-outline)
 *   pnpm run eval:guardrails en-prayer --prompt old.txt  with another system prompt, to compare
 *
 * Writes scripts/eval/results/guardrails-<time>.md, and the system prompt next to it (gitignored).
 *
 * Not like the real chat: the model has no tools (the sources come from `guardrail-sources.ts`, as
 * if a search had just returned them), and a turn is one message with the conversation written in it.
 */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { buildChatHistory } from "@/lib/chat/history";
import { GUARDRAILS, type GuardrailCase } from "@/lib/guardrails";
import { buildSystemPrompt, buildUserMessage } from "@/lib/rag/system-prompt";
import { answerReminder } from "@/lib/rag/tool-loop-policy";
import { toToolChunk } from "@/lib/rag/tools/shared/chunk-formatting";
import type { UiLanguage } from "@/lib/types";
import { GUARDRAIL_SOURCES } from "./guardrail-sources";

const MAX_CALLS = 40;
const AT_ONCE = 4;

const UI_LANGUAGES: Record<string, UiLanguage> = { it: "ita", en: "eng", es: "spa" };
const CALENDAR = `Today is Friday, 2026-12-25. "This year" is 2026, "next year" 2027.
"Come, Follow Me" this week: December 21–27: We Have Waited for Him (Christmas). Manual: Come, Follow Me—For Home and Church: Old Testament 2026. For its lesson, come_follow_me with find "2026-12-21".`;

/** The example as the chat would send it, in one message. */
function chatTurn({ id, message, earlier = [], topic }: GuardrailCase): string {
  const sources = topic ? GUARDRAIL_SOURCES[topic] : [];
  const { messages, codeOf } = buildChatHistory(
    earlier.flatMap(({ user, assistant }) => [
      { role: "user", content: user, sourcesJson: null },
      { role: "assistant", content: assistant, sourcesJson: null },
    ])
  );
  const parts = [buildUserMessage(message, [], { uiLanguage: UI_LANGUAGES[id.slice(0, 2)], calendar: CALENDAR, codeOf })];
  if (messages.length) {
    parts.unshift("The conversation so far:", ...messages.map(({ role, content }) => `<${role}>\n${content}\n</${role}>`), "The user's new message:");
  }
  if (sources.length) {
    const chunks = sources.map((source) => toToolChunk(source, codeOf(source.id), { fullText: true }));
    parts.push("You have already used your one round of tool calls for this question. Results:", JSON.stringify({ total: chunks.length, chunks }), answerReminder(message));
  }
  return parts.join("\n\n");
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { prompt: { type: "string" } } });
const wanted = positionals.flatMap((ids) => ids.split(","));
const results = join(import.meta.dirname, "results");
const name = `guardrails-${new Date().toISOString().replace(/\W/g, "-")}`;
const promptFile = join(results, `${name}.prompt.txt`);
const emptyFolder = mkdtempSync(join(tmpdir(), "guardrails-")); // where Claude Code runs, away from this project

async function readExamples() {
  const examples: { rule: string; expected: string; example: GuardrailCase }[] = [];
  for (const { id } of GUARDRAILS) {
    const { refuse, keep }: Record<"refuse" | "keep", GuardrailCase[]> = await import(`@/lib/guardrails/${id}.cases`);
    examples.push(...refuse.map((example) => ({ rule: id, expected: "refuse", example })));
    examples.push(...keep.map((example) => ({ rule: id, expected: "keep", example })));
  }
  return wanted.length ? examples.filter(({ example }) => wanted.includes(example.id)) : examples;
}

/**
 * One call. Only the variables Claude Code needs, so no key or setting of this shell reaches it.
 * Like the chat, it asks for no thinking; Haiku 5.5 may think a little anyway.
 */
async function ask(message: string): Promise<{ result: string; is_error: boolean; duration_api_ms: number; usage: { output_tokens: number } }> {
  const { HOME, USER, PATH, TMPDIR } = process.env;
  const call = promisify(execFile)(
    "claude",
    ["-p", message, "--model", "haiku", "--system-prompt-file", promptFile, "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--output-format", "json"],
    { cwd: emptyFolder, env: { ...{ HOME, USER, PATH, TMPDIR }, NODE_ENV: "production", MAX_THINKING_TOKENS: "0" }, timeout: 180_000 }
  );
  call.child.stdin?.end();
  return JSON.parse((await call).stdout);
}

async function main() {
  const examples = await readExamples();
  if (process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is set: these calls would be paid. Unset it first.");
  if (!examples.length) throw new Error("No example has this id.");
  if (examples.length > MAX_CALLS) throw new Error(`${examples.length} calls, over the limit of ${MAX_CALLS}: name the examples to try.`);

  process.env.RAG_VERSE_TABLE = "true"; // as in production
  mkdirSync(results, { recursive: true });
  writeFileSync(promptFile, values.prompt ? readFileSync(values.prompt) : buildSystemPrompt());

  const answers: string[] = [];
  const queue = [...examples.entries()];
  let failed: unknown;
  const worker = async () => {
    for (let next = queue.shift(); next && !failed; next = queue.shift()) {
      const [i, { rule, expected, example }] = next;
      try {
        const { result, is_error, duration_api_ms, usage } = await ask(chatTurn(example));
        if (is_error) throw new Error(result);
        answers[i] = `## ${example.id} (${rule}: ${expected}, ${(duration_api_ms / 1000).toFixed(1)} s, ${usage.output_tokens} tokens)\n\n> ${example.message.replaceAll("\n", "\n> ")}\n\n${result}\n`;
        console.log(`done  ${example.id}`);
      } catch (error) {
        failed = error; // most likely the subscription's limit: ask nothing more
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  writeFileSync(join(results, `${name}.md`), answers.filter(Boolean).join("\n"));
  console.log(`${answers.filter(Boolean).length} of ${examples.length} answers in scripts/eval/results/${name}.md`);
  if (failed) throw failed;
}

void main().finally(() => rmSync(emptyFolder, { recursive: true }));
