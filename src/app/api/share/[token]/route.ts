import { sharedChatResponse } from "@/lib/chat/share";

export const runtime = "nodejs";

// Public (no auth): a shared chat for the apps, which open /share/ links themselves.
export async function GET(_: Request, { params }: { params: Promise<{ token: string }> }) {
  return sharedChatResponse((await params).token);
}
