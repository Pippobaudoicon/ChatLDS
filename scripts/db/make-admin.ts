/**
 * Make a user an admin of ChatLDS: the first one, as there is no endpoint for it.
 *
 *   pnpm run db:make-admin -- <email>           # dry run: shows who and where, writes nothing
 *   pnpm run db:make-admin -- <email> --write   # sets role = admin in $DATABASE_URL
 *
 * The role alone opens nothing: every admin endpoint also wants two-factor sign-in, which
 * they turn on in the admin app with their password. An admin can undo it there.
 */
import { eq } from "drizzle-orm";
import { authAccounts, authUsers } from "@/lib/auth/schema";
import { getDb } from "@/lib/db";

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const write = args.includes("--write");
  const email = args.find((arg) => !arg.startsWith("--"))?.toLowerCase();
  if (!email) throw new Error("Usage: pnpm run db:make-admin -- <email> [--write]");

  const db = getDb();
  console.log(`Database: ${new URL(process.env.DATABASE_URL!).hostname}`);
  const [user] = await db.select().from(authUsers).where(eq(authUsers.email, email));
  if (!user) throw new Error("No user with this email");
  const accounts = await db
    .select({ provider: authAccounts.providerId })
    .from(authAccounts)
    .where(eq(authAccounts.userId, user.id));
  const hasPassword = accounts.some((account) => account.provider === "credential");
  console.log(
    `User: ${user.id}, role ${user.role}, email ${user.emailVerified ? "" : "NOT "}confirmed, ` +
      `${hasPassword ? "has a password" : "NO password"}, two-factor ${user.twoFactorEnabled ? "on" : "off"}`
  );
  if (!user.emailVerified) throw new Error("Email not confirmed: it could be someone else's address");
  if (user.banned) throw new Error("This user is banned");
  if (!hasPassword) console.log("They need a password to turn on two-factor: /account, change password.");

  if (!write) return console.log("Dry run: nothing written.");
  await db.update(authUsers).set({ role: "admin" }).where(eq(authUsers.id, user.id));
  console.log("Done: role = admin.");
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
