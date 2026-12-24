import type { NextRequest } from "next/server";
import { cachedJson, requireSession } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id, email, name, role } = s.user;
  return cachedJson(req, { user: { id, email, name, role } });
}
