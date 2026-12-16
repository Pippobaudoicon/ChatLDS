import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { SearchPageClient } from "@/components/search/SearchPageClient";
import { getUserPreferences } from "@/lib/db/user-settings";

export default async function SearchPage() {
  const { userId } = await auth.protect();
  // Consent withdrawn: the chat has the line to turn it back on.
  if (!(await getUserPreferences(userId)).sensitiveDataConsent) redirect("/chat");
  return <SearchPageClient />;
}
