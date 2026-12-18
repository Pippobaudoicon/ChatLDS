import { requireUserId } from "@/lib/auth/user";
import { SearchPageClient } from "@/components/search/SearchPageClient";

export default async function SearchPage() {
  await requireUserId("/search");
  return <SearchPageClient />;
}
