/**
 * Bring the production Clerk users over to Better Auth, with the same ids.
 *
 *   pnpm run db:import-clerk -- <export.csv>           # dry run: reads, prints, writes nothing
 *   pnpm run db:import-clerk -- <export.csv> --write   # stores them in $DATABASE_URL
 *
 * <export.csv>: Clerk dashboard > Settings > User exports. It is the only place with the
 * password hashes; names, emails and Google links come from Clerk's API
 * ($CLERK_SECRET_KEY, which must belong to the same instance). Can run again: people
 * already there are left as they are. Keep the CSV out of the repo and delete it after.
 * Prints ids, never emails or hashes.
 */
import { readFileSync } from "node:fs";
import { createClerkClient, type User } from "@clerk/nextjs/server";
import { saveAuthRows, toAuthRows } from "@/lib/auth/clerk-bridge";

// RFC 4180: quoted fields may hold commas, quotes ("") and line breaks.
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const row = rows[rows.length - 1];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') row[row.length - 1] += text[i++];
      else quoted = !quoted;
    } else if (c === "," && !quoted) row.push("");
    else if (c === "\n" && !quoted) rows.push([""]);
    else if (c !== "\r" || quoted) row[row.length - 1] += c;
  }
  const [header, ...data] = rows.filter((row) => row.length > 1);
  return data.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""])));
}

async function allUsers(): Promise<User[]> {
  const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  const users: User[] = [];
  for (;;) {
    const { data, totalCount } = await clerk.users.getUserList({
      limit: 500,
      offset: users.length,
      orderBy: "+created_at",
    });
    users.push(...data);
    if (data.length === 0 || users.length >= totalCount) return users;
  }
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const write = args.includes("--write");
  const file = args.find((arg) => !arg.startsWith("--"));
  if (!file) throw new Error("Usage: pnpm run db:import-clerk -- <export.csv> [--write]");

  const exported = new Map(
    parseCsv(readFileSync(file, "utf8")).map((row) => [row.id, row.password_digest])
  );
  const users = await allUsers();
  const problems: string[] = [];
  const ready: ReturnType<typeof toAuthRows>[] = [];
  const emails = new Map<string, string>();

  for (const user of users) {
    const hash = exported.get(user.id);
    if (hash === undefined) problems.push(`${user.id}: not in the CSV, export again`);
    if (hash && !hash.startsWith("$2")) problems.push(`${user.id}: password is not bcrypt`);
    if (user.twoFactorEnabled) problems.push(`${user.id}: two-factor sign-in, which we don't have`);
    if (user.banned) problems.push(`${user.id}: banned in Clerk`);
    if (!user.primaryEmailAddressId) {
      problems.push(`${user.id}: no email, skipped`);
      continue;
    }
    const rows = toAuthRows(user, hash?.startsWith("$2") ? hash : undefined);
    const twin = emails.get(rows.user.email);
    if (twin) problems.push(`${user.id}: same email as ${twin}`);
    if (!rows.user.emailVerified) problems.push(`${user.id}: email not verified`);
    if (rows.accounts.length === 0) problems.push(`${user.id}: no password or Google, email code only`);
    emails.set(rows.user.email, user.id);
    ready.push(rows);
  }
  const known = new Set(users.map((user) => user.id));
  for (const id of exported.keys()) {
    if (!known.has(id)) problems.push(`${id}: in the CSV but not in Clerk (wrong key, or deleted)`);
  }

  const withAccount = (provider: string) =>
    ready.filter((rows) => rows.accounts.some((a) => a.providerId === provider)).length;
  console.log(`Clerk: ${users.length} users. CSV: ${exported.size} rows.`);
  console.log(`Ready: ${ready.length} (${withAccount("credential")} with password, ${withAccount("google")} with Google).`);
  console.log(problems.length ? `To check:\n  ${problems.join("\n  ")}` : "Nothing to check.");

  if (!write) return console.log("Dry run: nothing written.");
  console.log(`Writing to ${new URL(process.env.DATABASE_URL!).hostname}`);
  for (const rows of ready) await saveAuthRows(rows);
  console.log(`Stored ${ready.length} users.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
