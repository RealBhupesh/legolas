import type { NextRequest } from "next/server";
import { demoMode } from "@/lib/demo/mode";
import { cachedJson, requireSession } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id, email, name, role } = s.user;
  return cachedJson(req, { user: { id, email, name, role }, demo: demoMode() });
}
