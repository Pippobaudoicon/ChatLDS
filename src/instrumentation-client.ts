import { initBotId } from "botid/client/core";
import { BOT_CHECKED } from "@/lib/auth/bot-paths";

// Vercel BotID: an invisible check on the sign-in forms. The browser solves it and sends the
// proof with these requests; sentinel.ts asks Vercel what it was.
// On its own BotID never sends the request if its script doesn't load (an extension, a filter,
// Vercel down), and nobody there could sign in. So after a failure or 3 seconds it goes without
// the proof, exactly once, and the server decides.
const WAIT_MS = 3000;
type Init = RequestInit & { turn?: { sent: boolean } };

const send = window.fetch;
// What BotID calls once it has the proof.
window.fetch = async (input: RequestInfo | URL, init?: Init) => {
  if (init?.turn?.sent) throw new Error("Already sent without BotID's proof");
  if (init?.turn) init.turn.sent = true;
  return send(input, init);
};
initBotId({
  protect: Object.keys(BOT_CHECKED).map((path) => ({ path: `/api/auth${path}`, method: "POST" })),
});
const checked: (input: RequestInfo | URL, init?: Init) => Promise<Response> = window.fetch;

window.fetch = (input: RequestInfo | URL, init?: Init) => {
  // BotID itself, after loading its second script: still the same request, already timed below.
  if (init?.turn) return checked(input, init);
  const turn = { sent: false };
  const answer = checked(input, { ...init, turn });
  if (turn.sent) return answer; // not a request BotID protects
  return new Promise<Response>((resolve, reject) => {
    const sendAnyway = () => {
      if (turn.sent) return;
      turn.sent = true;
      resolve(send(input, init));
    };
    const timer = setTimeout(sendAnyway, WAIT_MS);
    answer
      .then(resolve, (err) => (turn.sent ? reject(err) : sendAnyway()))
      .finally(() => clearTimeout(timer));
  });
};
