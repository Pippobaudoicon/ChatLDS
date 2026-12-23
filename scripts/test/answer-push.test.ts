/**
 * The "answer ready" push: which writes keep, take and clear the device token, and what
 * Google receives. The database and Google are a stubbed fetch.
 *
 * Run: `pnpm run test:answer-push`
 */
import { generateKeyPairSync } from "node:crypto";
import { getDb } from "@/lib/db";
import type { Conversation } from "@/lib/db/schema";
import {
  claimGeneration,
  completeGenerationUpdates,
  markGenerationError,
  recoverStaleGeneration,
  releasePendingInitialTurn,
  setNotifyToken,
  withoutNotifyToken,
} from "@/lib/chat/turn-store";
import { sendAnswerReady } from "@/lib/push/answer-ready";
import { captureConsole } from "./capture-console";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};

process.env.DATABASE_URL = "postgresql://u:p@db.test/db";
process.env.FIREBASE_PROJECT_ID = "test-project";
process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = JSON.stringify({
  client_email: "push@test.iam.gserviceaccount.com",
  private_key: generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey,
});

type Statement = { query: string; params: unknown[] };
let statements: Statement[] = [];
let dbRows: string[][] = [];
const google: { url: string; auth: string | null; body: string }[] = [];
let fcmReply = () => Response.json({ name: "sent" });
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const body = String(init?.body ?? "");
  if (url.includes("googleapis.com")) {
    google.push({ url, auth: new Headers(init?.headers).get("authorization"), body });
    return url.includes("oauth2") ? Response.json({ access_token: "access" }) : fcmReply();
  }
  const sent = JSON.parse(body) as Statement | { queries: Statement[] };
  const result = { command: "UPDATE", rowCount: dbRows.length, rows: dbRows, fields: [{ name: "x", dataTypeID: 25 }] };
  if (!("queries" in sent)) {
    statements = [sent];
    return Response.json(result);
  }
  statements = sent.queries;
  return Response.json({ results: sent.queries.map((_, i) => (i ? { ...result, rows: [] } : result)) });
};

const ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "device-token";
const clears = ({ query }: Statement) => {
  // drizzle sends every value as a parameter, null included.
  const index = /"notify_token" = \$(\d+)/.exec(query.split(" where ")[0])?.[1];
  return !!index && statements[0].params[Number(index) - 1] === null;
};

void (async () => {
  dbRows = [["streaming"]];
  const running = await setNotifyToken(ID, "user_a", TOKEN);
  const [store] = statements;
  check(
    "a token is stored only while streaming, for the owner, in one statement",
    running === "streaming" &&
      statements.length === 1 &&
      store.query.includes(
        `"notify_token" = case when "rag_conversations"."generation_status" = 'streaming' then $1::text end`
      ) &&
      store.query.split(" where ")[1].includes('"clerk_user_id" = ') &&
      store.params.includes("user_a") &&
      store.params.includes(ID)
  );
  check(
    "leaving a token does not move the conversation in the list",
    store.query.includes('"updated_at" = "rag_conversations"."updated_at"')
  );
  dbRows = [["complete"]];
  check("the caller learns the answer was already complete", (await setNotifyToken(ID, "user_a", TOKEN)) === "complete");
  dbRows = [];
  check("someone else's conversation: nothing", (await setNotifyToken(ID, "user_b", TOKEN)) === undefined);

  dbRows = [[TOKEN]];
  const [completed] = await getDb().batch([...completeGenerationUpdates(ID, "turn")]);
  const [take, clear] = statements;
  check(
    "completion returns the token, then clears it in the same transaction",
    completed[0].notifyToken === TOKEN &&
      statements.length === 2 &&
      !take.query.split(" where ")[0].includes("notify_token") &&
      take.query.includes('"active_turn_id" = ') &&
      take.query.endsWith('returning "notify_token"') &&
      /set "notify_token" = \$1/.test(clear.query) &&
      clear.params[0] === null
  );
  check(
    "completion never clears the token of a turn still streaming",
    clear.query.split(" where ")[1].includes('"generation_status" = ') && clear.params.includes("complete")
  );

  dbRows = [];
  await markGenerationError(ID, "turn");
  check("an error clears the token", clears(statements[0]));
  await recoverStaleGeneration({ id: ID, activeTurnId: "turn" } as Conversation, "user_a");
  check("stale recovery clears the token", clears(statements[0]));
  await releasePendingInitialTurn(ID, 1, "user_a");
  check("a refused first turn clears the token", clears(statements[0]));
  const claim = { conversationId: ID, userId: "user_a", turnId: "turn", activeStreamId: null };
  await claimGeneration({ ...claim, fromPendingInitialTurn: false });
  check("a new turn never inherits a token", clears(statements[0]));
  await claimGeneration({ ...claim, fromPendingInitialTurn: true });
  check("a pending first turn keeps the token left for it", !statements[0].query.includes("notify_token"));

  check(
    "the API row has no token",
    !("notifyToken" in withoutNotifyToken({ id: ID, notifyToken: TOKEN } as Conversation))
  );

  await sendAnswerReady(TOKEN, ID);
  const [oauth, push] = google;
  const claims = new URLSearchParams(oauth.body).get("assertion")!.split(".")[1];
  check(
    "messaging scope, project URL and bearer",
    JSON.parse(Buffer.from(claims, "base64url").toString()).scope ===
      "https://www.googleapis.com/auth/firebase.messaging" &&
      push.url === "https://fcm.googleapis.com/v1/projects/test-project/messages:send" &&
      push.auth === "Bearer access"
  );
  check(
    "the message is exactly this: no conversation content",
    push.body ===
      JSON.stringify({
        message: {
          token: TOKEN,
          data: { conversationId: ID },
          android: {
            priority: "HIGH",
            ttl: "3600s",
            notification: {
              title_loc_key: "push_answer_title",
              body_loc_key: "push_answer_body",
              channel_id: "answers",
              tag: ID,
            },
          },
        },
      })
  );

  for (const [label, reply] of [
    ["refused", () => new Response(`bad ${TOKEN}`, { status: 404 })],
    ["unreachable", () => { throw new Error(`no route for ${TOKEN}`); }],
  ] as [string, () => Response][]) {
    fcmReply = reply;
    const { logged } = await captureConsole(() => sendAnswerReady(TOKEN, ID));
    check(`${label}: logged without the token, never thrown`, logged.length === 1 && !logged[0].includes(TOKEN));
  }

  delete process.env.FIREBASE_PROJECT_ID;
  const before = google.length;
  await sendAnswerReady(TOKEN, ID);
  check("no FIREBASE_PROJECT_ID: nothing is sent", google.length === before);

  if (failures > 0) process.exit(1);
})();
