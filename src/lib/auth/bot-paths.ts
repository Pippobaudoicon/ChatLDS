// What Vercel BotID checks, under /api/auth: the website's sign-up, sign-in and emailed-code
// requests. Read by the browser (instrumentation-client.ts) and the server (sentinel.ts).
export const BOT_CHECKED: Record<string, string> = {
  "/sign-up/email": "sign-up",
  "/sign-in/email": "sign-in",
  "/sign-in/email-otp": "sign-in",
  "/sign-in/social": "sign-in",
  "/email-otp/send-verification-otp": "email-code",
  "/email-otp/request-password-reset": "email-code",
};
