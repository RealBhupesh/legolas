import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runView } from "@/lib/db/repo";
import { json, requireSession } from "@/lib/http";
import { LIMITS } from "@/lib/config";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id } = await params;
  const view = await runView(await getDb(), id);
  if (!view) return json({ error: "not found" }, 404);
  return json({ ...view, limits: { runCompanies: LIMITS.runCompanies } });
}
