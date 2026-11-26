import type { NextRequest } from "next/server";
import { json, requireSession } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id, email, name, role } = s.user;
  return json({ user: { id, email, name, role } });
}
