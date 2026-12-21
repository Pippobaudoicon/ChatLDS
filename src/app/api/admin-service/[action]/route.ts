import { adminService } from "@/lib/auth/admin-service";

export const runtime = "nodejs";

// The admin MCP's actions, server to server (lib/auth/admin-service.ts).
const handle = async (req: Request, { params }: { params: Promise<{ action: string }> }) =>
  adminService(req, (await params).action);

export { handle as GET, handle as POST };
