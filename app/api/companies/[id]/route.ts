import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { companyView } from "@/lib/db/deals";
import { cachedJson, json, requireSession } from "@/lib/http";

export const runtime = "nodejs";

/** One company's permanent record: public data, latest evidence, runs, page snapshots, events and notes. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id } = await params;
  const view = await companyView(await getDb(), id);
  return view ? cachedJson(req, view) : json({ error: "not found" }, 404);
}
