import { getUserId } from "@/lib/auth/user";
import { deleteAccount } from "@/lib/auth/delete-account";

export const runtime = "nodejs";

// DELETE /api/account — erase the signed-in user's data, then the
// account (App Store / Play account-deletion requirement). Real users only:
// guests have no account, so no getViewer().
export async function DELETE() {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  try {
    await deleteAccount(userId);
  } catch (err) {
    console.error("[account] delete failed", err);
    return Response.json({ error: "Account deletion failed" }, { status: 502 });
  }
  return new Response(null, { status: 204 });
}
