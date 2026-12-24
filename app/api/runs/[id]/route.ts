import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runView } from "@/lib/db/repo";
import { cachedJson, json, requireSession } from "@/lib/http";
import { LIMITS } from "@/lib/config";
import { activeJobForRun, lastJobForRun } from "@/lib/jobs/queue";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id } = await params;
  const db = await getDb();
  const view = await runView(db, id);
  if (!view) return json({ error: "not found" }, 404);
  const active = await activeJobForRun(db, id);
  const last = active ?? (await lastJobForRun(db, id));
  const job = last ? { status: last.status, kind: last.kind, attempts: last.attempts, last_error: last.last_error, updated_at: last.updated_at } : null;
  return cachedJson(req, { ...view, job, limits: { runCompanies: LIMITS.runCompanies } });
}
