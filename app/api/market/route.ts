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
  const stats = await marketStats(db);
  const list = await marketCompanies(db, marketFiltersFromParams(req.nextUrl.searchParams));
  const jobs = await db.query(
    `SELECT kind, status, attempts, last_error, created_at, finished_at FROM jobs WHERE kind LIKE 'market.%' ORDER BY created_at DESC LIMIT 5`,
  );
  return json({ stats, ...list, jobs: jobs.rows, can_manage: s.user.role === "admin", run_cap: LIMITS.runCompanies });
}
