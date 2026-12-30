import type { Metadata } from "next";
import { NewsPageClient } from "@/components/news/NewsPageClient";

export const metadata: Metadata = {
  title: "Novità | ChatLDS",
  description: "Cosa è cambiato in ChatLDS, in breve.",
  alternates: { canonical: "/novita" },
};

export default function NewsPage() {
  return <NewsPageClient />;
}
