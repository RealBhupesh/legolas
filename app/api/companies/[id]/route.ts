import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { companyHistory } from "@/lib/db/repo";
import { json, requireSession } from "@/lib/http";

export const runtime = "nodejs";

/** One company's permanent record: every run it appeared in and every dated page snapshot. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id } = await params;
  const h = await companyHistory(await getDb(), id);
  return h ? json(h) : json({ error: "not found" }, 404);
}
