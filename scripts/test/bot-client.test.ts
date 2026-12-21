/**
 * instrumentation-client.ts with the real BotID client in a minimal fake browser: a sign-in must
 * go out, once, whatever happens to BotID's script.
 *
 * Run: `pnpm run test:sentinel`
 */
let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

type Script = { src: string; onload(): void; onerror(err: Error): void };
const scripts: Script[] = [];
let load: (script: Script) => void; // what the network does with BotID's script
const sent: { url: string; proof: string | null; body: unknown }[] = [];
let offline = false;
const browser = globalThis as unknown as Record<string, unknown>;
Object.assign(browser, {
  window: globalThis,
  location: { origin: "https://chatlds.it", href: "https://chatlds.it/sign-in", host: "chatlds.it" },
  addEventListener: () => {},
  XMLHttpRequest: class {
    open() {}
    send() {}
    setRequestHeader() {}
  },
  document: {
    hidden: false,
    querySelector: (q: string) => scripts.find((s) => q === `script[src="${s.src}"]`) ?? null,
    createElement: () => ({}),
    head: { appendChild: (s: Script) => (scripts.push(s), setTimeout(() => load(s), 5)) },
  },
  fetch: async (url: string, init?: RequestInit) => {
    sent.push({ url, proof: new Headers(init?.headers).get("x-is-human"), body: init?.body });
    if (offline) throw new TypeError("Failed to fetch");
    return new Response("{}");
  },
});

void (async () => {
  await import("@/instrumentation-client");
  const signIn = () => fetch("/api/auth/sign-in/email", { method: "POST", body: "form" }).then(() => "sent", (e: Error) => e.message);
  const { error } = console;
  console.error = () => {};

  load = (s) => s.onerror(new Error("blocked"));
  const first = await signIn();
  check("script blocked: the first try is sent, without the proof", first === "sent" && sent.length === 1 && sent[0].proof === null && sent[0].body === "form");
  const started = Date.now();
  const second = await signIn();
  check("and the second, after 3 seconds at most", second === "sent" && sent.length === 2 && Date.now() - started < 3500);

  // The script answers after we gave up: no second request.
  const late = (browser.V_C as { push(c: unknown): void }).push;
  let challenge: object = { b: 1 };
  late(async () => challenge);
  await new Promise((resolve) => setTimeout(resolve, 20));
  check("a late answer doesn't send it again", sent.length === 2);

  check("with the script: sent once, with the proof", (await signIn()) === "sent" && sent.length === 3 && sent[2].proof === '{"b":1}');
  offline = true;
  check("no network: the error comes back, not a second try", (await signIn()) === "Failed to fetch" && sent.length === 4);
  offline = false;
  await fetch("/api/chat", { method: "POST" });
  check("other requests are left alone", sent.length === 5 && sent[4].proof === null);

  // BotID wants its second script (as for Deep Analysis), which takes longer than we wait.
  const heard: Record<string, () => void> = {};
  Object.assign(browser.document as object, {
    addEventListener: (name: string, fn: () => void) => (heard[name] = fn),
    removeEventListener: () => {},
  });
  browser.KPSDK = { configure() {} };
  challenge = { b: 0, d: 1 };
  load = (s) => {
    s.onload();
    setTimeout(() => (heard["kpsdk-load"](), heard["kpsdk-ready"]()), 3300);
  };
  const slow = await signIn();
  await new Promise((resolve) => setTimeout(resolve, 500));
  check("a second script that is late: sent once, without the proof", slow === "sent" && sent.length === 6 && sent[5].proof === null);

  console.error = error;
  process.exit(failures ? 1 : 0);
})();
