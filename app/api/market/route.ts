import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { LIMITS } from "@/lib/config";
import { json, requireSession } from "@/lib/http";
import { marketFiltersFromParams } from "@/lib/market/seed";
import { marketCompanies, marketStats } from "@/lib/market/view";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const db = await getDb();
  const jobs = await db.query<{ status: string }>(
    `SELECT kind, status, attempts, last_error, created_at, finished_at FROM jobs WHERE kind LIKE 'market.%' ORDER BY created_at DESC LIMIT 5`,
  );
  const working = jobs.rows.some((j) => j.status === "queued" || j.status === "running");
  const version = working ? null : JSON.stringify(jobs.rows);
  const [stats, list] = await Promise.all([
    marketStats(db, version),
    marketCompanies(db, marketFiltersFromParams(req.nextUrl.searchParams), version),
  ]);
  return json({ stats, ...list, jobs: jobs.rows, can_manage: s.user.role === "admin", run_cap: LIMITS.runCompanies });
}
