/** The account's `name` has at most this many characters, as the forms allow. */
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";

const NAME_MAX = 100;

/** For names we didn't ask for (Google, Clerk): cut, never refused. Not in the middle of an emoji. */
export const cutName = (name: string) => name.slice(0, NAME_MAX).replace(/[\uD800-\uDBFF]$/, "");

/** A name someone types here: sign-up and the account page. */
export const namePlugin = {
  id: "chatlds-name",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/sign-up/email" || ctx.path === "/update-user",
        handler: createAuthMiddleware(async (ctx) => {
          const { name } = (ctx.body ?? {}) as { name?: unknown };
          if (name === undefined || (typeof name === "string" && name.length <= NAME_MAX)) return;
          throw new APIError("BAD_REQUEST", { code: "INVALID_NAME", message: `A name has at most ${NAME_MAX} characters` });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
