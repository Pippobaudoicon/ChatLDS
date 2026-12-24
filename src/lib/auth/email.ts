import { createHash } from "node:crypto";
import { pickLanguage, type TextLanguage } from "@/components/chat/i18n";
import { getSlidingWindowRateLimit } from "@/lib/rag/cache";

const FROM = "ChatLDS <noreply+auth@chatlds.it>";
const EMAILS_PER_HOUR = 5;

type Purpose = "sign-in" | "email-verification" | "forget-password" | "change-email";

const COPY: Record<
  TextLanguage,
  {
    code: (code: string) => string;
    use: Record<"sign-in" | "email-verification" | "forget-password", string>;
    ignore: string;
    existingSubject: string;
    existing: string;
  }
> = {
  ita: {
    code: (code) => `${code} è il tuo codice ChatLDS`,
    use: {
      "sign-in": "Usalo per accedere a ChatLDS. Scade tra 10 minuti.",
      "email-verification": "Usalo per confermare la tua email su ChatLDS. Scade tra 10 minuti.",
      "forget-password": "Usalo per scegliere una nuova password. Scade tra 10 minuti.",
    },
    ignore: "Se non l'hai chiesto tu, ignora questa email e non dare il codice a nessuno.",
    existingSubject: "Hai già un account ChatLDS",
    existing:
      "Qualcuno, forse tu, ha provato a creare un account ChatLDS con questa email, ma ne hai già uno. Accedi da https://chatlds.it/sign-in: se non ricordi la password, scegli \"Inviami un codice\".\n\nSe non sei stato tu, ignora questa email.",
  },
  eng: {
    code: (code) => `${code} is your ChatLDS code`,
    use: {
      "sign-in": "Use it to sign in to ChatLDS. It expires in 10 minutes.",
      "email-verification": "Use it to confirm your email on ChatLDS. It expires in 10 minutes.",
      "forget-password": "Use it to choose a new password. It expires in 10 minutes.",
    },
    ignore: "If you didn't ask for it, ignore this email and don't give the code to anyone.",
    existingSubject: "You already have a ChatLDS account",
    existing:
      "Someone, maybe you, tried to create a ChatLDS account with this email, but you already have one. Sign in at https://chatlds.it/sign-in: if you don't remember your password, choose \"Email me a code\".\n\nIf it wasn't you, ignore this email.",
  },
  spa: {
    code: (code) => `${code} es tu código de ChatLDS`,
    use: {
      "sign-in": "Úsalo para iniciar sesión en ChatLDS. Caduca en 10 minutos.",
      "email-verification": "Úsalo para confirmar tu correo en ChatLDS. Caduca en 10 minutos.",
      "forget-password": "Úsalo para elegir una nueva contraseña. Caduca en 10 minutos.",
    },
    ignore: "Si no lo has pedido tú, ignora este correo y no des el código a nadie.",
    existingSubject: "Ya tienes una cuenta de ChatLDS",
    existing:
      "Alguien, quizá tú, ha intentado crear una cuenta de ChatLDS con este correo, pero ya tienes una. Inicia sesión en https://chatlds.it/sign-in: si no recuerdas la contraseña, elige \"Enviarme un código\".\n\nSi no has sido tú, ignora este correo.",
  },
};

function copyFor(headers: Headers | undefined) {
  const accepted = headers?.get("accept-language") ?? "";
  return COPY[pickLanguage(accepted.split(",").map((tag) => tag.split(";")[0]))];
}

/** The limit on emails to one address. */
export function emailLimiter(to: string) {
  return {
    limiter: getSlidingWindowRateLimit("auth-email", EMAILS_PER_HOUR, "1 h"),
    key: createHash("sha256").update(to.toLowerCase()).digest("hex"),
    limit: EMAILS_PER_HOUR,
    window: "1 h",
  };
}

/** Whether this address can still get an email this hour. Only reads the count. */
export async function canEmail(to: string) {
  const { limiter, key } = emailLimiter(to);
  const left = await limiter?.getRemaining(key).catch(() => null);
  return !left || left.remaining > 0;
}

// Resend's REST API: one call, so no SDK.
async function send(to: string, subject: string, text: string) {
  // Better Auth's own limits are per IP: this one stops many of them flooding one inbox.
  // It logs the error and answers as usual, so it doesn't reveal who has an account.
  const { limiter, key: inbox } = emailLimiter(to);
  const limit = await limiter?.limit(inbox);
  if (limit && !limit.success) throw new Error("Too many emails to one address this hour");
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    if (process.env.NODE_ENV === "production") throw new Error("RESEND_API_KEY is not set");
    console.info(`[auth] no RESEND_API_KEY, email to ${to}: ${subject}`);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
}

export async function sendCode(to: string, code: string, purpose: Purpose, headers?: Headers) {
  const t = copyFor(headers);
  // Nobody can change email yet.
  const use = purpose === "change-email" ? "" : t.use[purpose];
  await send(to, t.code(code), `${code}\n\n${use}\n\n${t.ignore}`);
}

/** Sign-up with a known email looks the same on screen, so the owner learns it here. */
export async function sendExistingAccount(to: string, headers?: Headers) {
  const t = copyFor(headers);
  await send(to, t.existingSubject, t.existing);
}
