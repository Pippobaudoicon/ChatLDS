import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { isRecent } from "@/lib/auth/admin";
import { safeRedirect } from "@/lib/auth/safe-redirect";
import { getAuth } from "@/lib/auth/server";

/** The admin app sends admins here to turn on, or give, their authenticator code. */
export default async function TwoFactorPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_url?: string | string[] }>;
}) {
  const redirectTo = safeRedirect((await searchParams).redirect_url);
  const session = await getAuth().api.getSession({
    headers: await headers(),
    query: { disableRefresh: true },
  });
  if (!session) {
    redirect(`/sign-in?redirect_url=${encodeURIComponent(`/two-factor?redirect_url=${encodeURIComponent(redirectTo)}`)}`);
  }
  const { role, twoFactorEnabled } = session.user as typeof session.user & {
    role?: string | null;
    twoFactorEnabled?: boolean | null;
  };
  if (!role?.split(",").includes("admin")) redirect("/chat");
  const { twoFactorAt } = session.session as { twoFactorAt?: Date | null };
  if (twoFactorEnabled && isRecent(twoFactorAt)) redirect(redirectTo);
  return <AuthShell mode="two-factor" redirectTo={redirectTo} twoFactorEnabled={!!twoFactorEnabled} />;
}
