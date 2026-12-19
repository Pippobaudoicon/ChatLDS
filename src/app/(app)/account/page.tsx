import { AccountPageClient } from "@/components/account/AccountPageClient";
import { requireUserId } from "@/lib/auth/user";

export default async function AccountPage() {
  await requireUserId("/account");
  return <AccountPageClient />;
}
