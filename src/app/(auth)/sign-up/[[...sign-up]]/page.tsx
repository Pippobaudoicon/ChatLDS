import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { safeRedirect } from "@/lib/auth/safe-redirect";
import { getUserId } from "@/lib/auth/user";

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_url?: string | string[] }>;
}) {
  const redirectTo = safeRedirect((await searchParams).redirect_url);
  if (await getUserId()) redirect(redirectTo);
  return <AuthShell mode="sign-up" redirectTo={redirectTo} />;
}
