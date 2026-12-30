/**
 * Language-policy suite: local prompt-language detection, the /api/search
 * query router (`routeQueryLanguage`), and the chat rule that tools use the
 * main model's corpus-language arguments with no translation step.
 *
 * Run: `pnpm run test:language-policy`
 *
 * Pure and deterministic — no LLM/network. The routing model call is injected,
 * so these assert the routing *contract*: the local fast path skips the model,
 * cross-language prompts translate exactly once through the dedicated routing
 * model, and the one-shot fallback fires at most once.
 */
import { readFileSync } from "node:fs";
import {
  detectPromptLanguage,
  handbookLanguage,
  routeQueryLanguage,
  getRoutingModel,
  getRoutingFallbackModel,
  type RoutingModelRequest,
} from "@/lib/rag/language-routing";
import { buildSystemPrompt, buildUserMessage } from "@/lib/rag/system-prompt";
import { createSourceCodes } from "@/lib/rag/source-codes";
import { captureConsole } from "./capture-console";

let failures = 0;
function check(label: string, cond: boolean, detail = "") {
  if (!cond) failures += 1;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail && !cond ? `  (${detail})` : ""}`);
}

// A routing-model stub: records every request and returns/throws as configured.
function makeCall(
  behavior: (req: RoutingModelRequest, callIndex: number) =>
    | { inputLanguageCode: string; inputLanguageName: string; searchQuery: string }
    | "throw"
) {
  const requests: RoutingModelRequest[] = [];
  const call = async (req: RoutingModelRequest) => {
    const result = behavior(req, requests.length);
    requests.push(req);
    if (result === "throw") throw new Error("structured-output failure");
    return result;
  };
  return { call, requests };
}

async function main() {
  // Keep CHAT_MODEL set to a sentinel so we can prove routing ignores it.
  process.env.CHAT_MODEL = "sentinel/chat-model";
  delete process.env.RAG_ROUTING_MODEL;
  delete process.env.RAG_ROUTING_FALLBACK_MODEL;
  process.env.RAG_LANGUAGE_ROUTING = "true";

  // ── Local answer-language detection (no model, no translation) ────────────
  // tinyld only earns an explicit answer-language hint when confident (>= 0.9).
  // Short greetings, wrong low-confidence guesses, and mixed-language
  // instructions must stay `und` so we never assert the wrong language — the
  // generation model then naturally matches the original prompt.
  type DetectCase = { label: string; q: string; code: string; scripture?: "eng" | "ita" };
  const detectionCases: DetectCase[] = [
    // Low-confidence short greetings / wrong guesses -> und (the reported bug).
    { label: "`Hello` -> und (was it@0.20)", q: "Hello", code: "und" },
    { label: "`Grazie` -> und (was pl@0.17)", q: "Grazie", code: "und" },
    { label: "`Come stai?` -> und (was it@0.13)", q: "Come stai?", code: "und" },
    { label: "`Ciao, come stai?` -> und (it@0.09, too low to assert)", q: "Ciao, come stai?", code: "und" },
    // Mixed-language instructions: dominantly English by tokens, but the user
    // asked for another language -> und, so the model follows the instruction.
    { label: "Italian instruction over English -> und", q: "Rispondi in italiano: What does it mean that faith is not to have a perfect knowledge of things?", code: "und" },
    { label: "Spanish instruction over English -> und", q: "Responde en español: What does it mean that faith is a principle of action?", code: "und" },
    // Confident, genuinely single-language prompts -> detected hint.
    { label: "`What is faith?` -> en", q: "What is faith?", code: "en", scripture: "eng" },
    { label: "Italian topical question -> it", q: "Che cosa insegna il Libro di Mormon riguardo al pentimento?", code: "it", scripture: "ita" },
    // Multi-word scripture questions tinyld scores < 0.9 (proper nouns + numbers
    // drag it down) but are unambiguous -> dominance fallback. The reported bug:
    // these returned `und`, letting prior-turn Italian history override English.
    { label: "English scripture question (low tinyld score) -> en", q: "can you help me understand better John 3?", code: "en", scripture: "eng" },
    { label: "English scripture question w/ verse -> en", q: "Can you explain what John 3:16 means?", code: "en", scripture: "eng" },
    { label: "English `What does Alma 32 teach about faith?` -> en", q: "What does Alma 32 teach about faith?", code: "en", scripture: "eng" },
    { label: "Italian scripture question -> it", q: "Puoi aiutarmi a capire meglio Giovanni 3?", code: "it", scripture: "ita" },
    { label: "Italian `Cosa insegna Alma 32 sulla fede?` -> it", q: "Cosa insegna Alma 32 sulla fede?", code: "it", scripture: "ita" },
    // German question dragged below 0.9 by a proper noun + number -> dominance
    // fallback keeps it (de@0.100, above the calibrated floor).
    { label: "German scripture question (de@0.100) -> de", q: "kannst du mir Johannes 3 besser erklären?", code: "de" },
    // Negative: strings of foreign-looking proper names get a weak, near-random
    // top guess with no rival. Word count + low secondary alone would pass them;
    // the min-confidence floor (0.08) keeps them `und`.
    { label: "proper names Latin@0.039 -> und", q: "Gideon Teancum Pahoran Moroni Lehi", code: "und" },
    { label: "proper names Latin@0.048 -> und", q: "Liahona Cumorah Shazer Nahom Bountiful Irreantum", code: "und" },
    { label: "proper names Latin@0.073 -> und (just under the floor)", q: "Sariah Ishmael Zoram Laban Nephi", code: "und" },
    { label: "proper names Indonesian@0.061 -> und", q: "Onidah Antionah Zeezrom Antionum Melek", code: "und" },
    // Scripture references, both languages.
    { label: "Italian `Giovanni 3:16` -> it (Italian scripture)", q: "Giovanni 3:16", code: "it", scripture: "ita" },
    { label: "English `John 3:16` -> und (English fallback at the tool)", q: "John 3:16", code: "und" },
    { label: "bare reference `Alma 32:21` -> und", q: "Alma 32:21", code: "und" },
  ];
  for (const c of detectionCases) {
    const got = detectPromptLanguage(c.q);
    const codeOk = got.code === c.code;
    const scriptureOk = got.scriptureLanguage === c.scripture;
    // `und` must carry no concrete language name and no scripture preference.
    const undShapeOk = c.code !== "und" || (got.name === "the user's language" && got.scriptureLanguage === undefined);
    check(c.label, codeOk && scriptureOk && undShapeOk, JSON.stringify(got));
  }

  // ── /api/search: the General Handbook is searched in the language of the query ─
  for (const [q, ui, want] of [
    ["Quali sono i doveri del vescovo?", "eng", "ita"],
    ["¿Cuáles son los deberes del obispo?", "ita", "spa"],
    ["What does the handbook say about abortion?", "ita", "eng"],
    ["aborto", "spa", "spa"], // too short to tell: the UI language
    ["aborto", "fra", "eng"],
  ] as const) {
    const got = handbookLanguage(detectPromptLanguage(q).code, ui);
    check(`handbook language of "${q}" (UI ${ui}) -> ${want}`, got === want, got);
  }

  // ── Identity: English prompt on English index skips the model entirely ────
  {
    const { call, requests } = makeCall(() => "throw");
    const r = await routeQueryLanguage("What is faith?", { indexLanguage: "eng", call });
    check("English-on-English -> identity, zero translation calls", requests.length === 0 && r.translated === false && r.searchQuery === "What is faith?" && r.routingMs === 0);
  }

  // ── Kill switch: bypass routing models and preserve the original query ────
  {
    process.env.RAG_LANGUAGE_ROUTING = "false";
    const original = "Che cosa insegna il Libro di Mormon riguardo al pentimento?";
    const { call, requests } = makeCall(() => "throw");
    const r = await routeQueryLanguage(original, { indexLanguage: "eng", call });
    check("routing disabled -> zero model calls", requests.length === 0);
    check("routing disabled -> original query preserved", r.searchQuery === original && r.translated === false);
    check("routing disabled -> zero routing latency", r.routingMs === 0 && r.routingModel === undefined);
    process.env.RAG_LANGUAGE_ROUTING = "true";
  }

  // ── Translation: Italian prompt -> English query via the routing model ─────
  {
    const { call, requests } = makeCall(() => ({
      inputLanguageCode: "it",
      inputLanguageName: "Italian",
      searchQuery: "What does the Book of Mormon teach about repentance?",
    }));
    const r = await routeQueryLanguage(
      "Che cosa insegna il Libro di Mormon riguardo al pentimento?",
      { indexLanguage: "eng", call }
    );
    check("Italian prompt -> exactly one translation call", requests.length === 1);
    check("Italian prompt -> translated English query", r.translated === true && r.searchQuery === "What does the Book of Mormon teach about repentance?");
    check("routing uses RAG_ROUTING_MODEL, not CHAT_MODEL", requests[0].model === getRoutingModel() && requests[0].model !== process.env.CHAT_MODEL, requests[0]?.model);
    check("default routing model is openai/gpt-oss-120b", requests[0].model === "openai/gpt-oss-120b", requests[0]?.model);
    check("GPT-OSS routing uses low reasoning effort + 600-token budget", requests[0].reasoningEffort === "low" && requests[0].maxOutputTokens === 600);
    check("translated result records routingModel, no fallback", r.routingModel === getRoutingModel() && r.routingFallbackUsed === false);
  }

  // ── One-shot fallback: primary fails once, fallback succeeds ───────────────
  {
    const { call, requests } = makeCall((_req, i) =>
      i === 0
        ? "throw"
        : { inputLanguageCode: "it", inputLanguageName: "Italian", searchQuery: "faith in Jesus Christ" }
    );
    const { result: r, logged } = await captureConsole(() =>
      routeQueryLanguage("Cos'è la fede in Gesù Cristo?", { indexLanguage: "eng", call })
    );
    check("primary failure -> exactly one fallback call (2 total)", requests.length === 2);
    check(
      "primary failure is logged once, with the error's name and not its text",
      logged.length === 1 && logged[0].startsWith("Language routing primary model failed") && logged[0].endsWith('{"name":"Error"}'),
      JSON.stringify(logged)
    );
    check("fallback uses RAG_ROUTING_FALLBACK_MODEL", requests[1].model === getRoutingFallbackModel() && requests[1].model === "openai/gpt-5.4-mini");
    check("fallback success flagged + recorded as routingModel", r.routingFallbackUsed === true && r.routingModel === getRoutingFallbackModel() && r.searchQuery === "faith in Jesus Christ");
  }

  // ── Both fail: fail open, no retry loop ────────────────────────────────────
  {
    const { call, requests } = makeCall(() => "throw");
    const original = "Cos'è la fede in Gesù Cristo?";
    const { result: r, logged } = await captureConsole(() =>
      routeQueryLanguage(original, { indexLanguage: "eng", call })
    );
    check("primary + fallback failure -> exactly 2 calls (no retry loop)", requests.length === 2);
    check(
      "both failures are logged",
      logged.length === 2 &&
        logged[0].startsWith("Language routing primary model failed") &&
        logged[1].startsWith("Language routing fallback model failed (openai/gpt-5.4-mini); using original query"),
      JSON.stringify(logged)
    );
    check("both fail -> fail open with original query + und", r.translated === false && r.searchQuery === original && r.inputLanguageCode === "und" && r.routingModel === undefined);
  }

  // ── Chat route: no routing-model call on any turn ─────────────────────────
  // Chat never calls routeQueryLanguage, so no chat turn issues a routing-model
  // call. Proven statically against the route source plus the user-message
  // contract (the route handler can't be imported here — it pulls Clerk/DB).
  const routeSrc = readFileSync("src/app/api/chat/route.ts", "utf8");
  check("chat route no longer calls routeQueryLanguage (no global routing)", !routeSrc.includes("routeQueryLanguage"));
  check("chat route does not use TinyLD for answer language", !routeSrc.includes("detectPromptLanguage("));
  check("chat route records no `routing` latency phase", !routeSrc.includes('phase("routing"'));
  check("/api/search still routes its query", readFileSync("src/app/api/search/route.ts", "utf8").includes("routeQueryLanguage("));

  // The no-tool greeting "Ciao, come stai?" is low-confidence (und): the user
  // message must NOT assert a concrete language, it falls back to "match the
  // original prompt", and it carries no globally translated "Search query" block.
  const greetingMsg = buildUserMessage(
    "Ciao, come stai?",
    [],
    { uiLanguage: "eng", codeOf: createSourceCodes() }
  );
  check("`Ciao, come stai?` message does not assert a detected language", !/Answer in Italian \(it\)/.test(greetingMsg));
  check("message delegates answer-language inference to the main model", /Infer the answer language directly/.test(greetingMsg));
  check("`Ciao, come stai?` message has no translated Search query block", !/Search query/i.test(greetingMsg));

  const misdetectedMsg = buildUserMessage(
    "Chi erano i consiglieri di Mosè?",
    [],
    { uiLanguage: "eng", codeOf: createSourceCodes() }
  );
  check("misdetected Italian prompt carries no French answer hint", !/French|\\(fr\\)/i.test(misdetectedMsg));

  // Short name questions ("Chi era Moroni?") detect as `und` and sit under
  // English instructions: the message must point the model at the Question's
  // own words, not at the English wrapper, and still assert no language.
  const shortNameMsg = buildUserMessage("Chi era Moroni?", [], { uiLanguage: "ita", codeOf: createSourceCodes() });
  check("`Chi era Moroni?` detects as und (no hint possible)", detectPromptLanguage("Chi era Moroni?").code === "und");
  check("message infers the language from the Question's words, not the instructions", /from the words of the Question below, not from these instructions or the sources/.test(shortNameMsg));
  check("message covers short questions made mostly of names", shortNameMsg.includes("A short question made mostly of names is in the language of its other words"));
  check("short-name message asserts no detected language", !/Answer in Italian/.test(shortNameMsg));

  // ── Chat tools: the main model writes corpus-language arguments ─────────
  // Static wiring: each tool owns the right language policy.
  const semanticSrc = readFileSync("src/lib/rag/tools/semantic-search/tool.ts", "utf8");
  const conferenceSrc = readFileSync("src/lib/rag/tools/search-conference-talks/tool.ts", "utf8");
  const scriptureSrc = readFileSync("src/lib/rag/tools/lookup-scripture-passage/tool.ts", "utf8");
  check("semantic_search asks the main model for corpus-language query", semanticSrc.includes("translate it yourself"));
  check("search_conference_talks asks the main model for corpus-language query + title", conferenceSrc.includes("translate them yourself"));
  check("chat retrieval tools perform NO translation", [semanticSrc, conferenceSrc, scriptureSrc].every((src) => !src.includes("routeQueryLanguage") && !src.includes("resolver")));
  check("lookup_scripture_passage requires main-model language selection", scriptureSrc.includes('.enum(["eng", "ita"])') && scriptureSrc.includes('retrieve(reference, ["scriptures"], language'));

  // ── Answer shape: no progress preamble, chip-only citations, no translation note
  const systemPrompt = buildSystemPrompt();
  check("prompt asks for no text before tool calls", systemPrompt.includes("without writing any text before them") && !systemPrompt.includes("Emit that sentence before the first tool call"));
  check("prompt keeps markdown reference links in every language", systemPrompt.includes("In every answer language, whenever you name a scripture reference"));
  check("prompt forbids parenthesized citation markers", systemPrompt.includes("never wrap markers or linked references in parentheses"));
  check("prompt forbids source-language/translation notes", systemPrompt.includes("Do not add notes about the language of the sources"));
  check("prompt judges the answer language by the question's own words", systemPrompt.includes("judged by the words of the question itself"));
  check("prompt keeps people who share a name distinct", systemPrompt.includes("When a name belongs to several people or places") && systemPrompt.includes("Captain Moroni"));
  check("route sends sources after each tool step", routeSrc.includes('part.type === "finish-step"'));

  check("route no longer overwrites the retrieval cache with the final answer", !routeSrc.includes("setInCache("));

  console.log(`\n${failures === 0 ? "All language-policy checks passed" : `${failures} check(s) failed`}`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
