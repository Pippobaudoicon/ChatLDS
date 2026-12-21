// The two deployments that share sign-in with an admin app (the chatlds-admin repo). Other
// previews and `next dev` have none. next.config.ts reads this too.
const isProduction = process.env.VERCEL_ENV === "production";
// dev.chatlds.it
const isDev = !isProduction && process.env.VERCEL_GIT_COMMIT_REF === "development";

export const ADMIN_ORIGIN = isProduction
  ? "https://admin.chatlds.it"
  : isDev
    ? "https://dev.admin.chatlds.it"
    : null;

// The session cookie has to reach the admin app, so it belongs to the whole of chatlds.it,
// where production and dev would overwrite each other's under one name.
export const COOKIE_PREFIX = isDev ? "chatlds-dev" : "chatlds";
