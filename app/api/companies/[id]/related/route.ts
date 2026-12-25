import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { relatedCompanies } from "@/lib/db/related";
import { cachedJson, json, requireSession } from "@/lib/http";

export const runtime = "nodejs";

/** Companies linked to this one by a shared detail in the public records, and the most similar ones. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const r = await relatedCompanies(await getDb(), (await params).id);
  return r ? cachedJson(req, r) : json({ error: "not found" }, 404);
}
