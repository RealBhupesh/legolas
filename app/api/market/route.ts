import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { listViews } from "@/lib/db/deals";
import { LIMITS } from "@/lib/config";
import { cachedJson, requireSession } from "@/lib/http";
import { marketFiltersFromParams } from "@/lib/market/seed";
import { pppMarkets } from "@/lib/market/ppp";
import { marketCompanies, marketSizes, marketStats } from "@/lib/market/view";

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
  const filters = marketFiltersFromParams(req.nextUrl.searchParams);
  const [stats, list, views, sizes, ppp] = await Promise.all([
    marketStats(db, version, filters.market),
    marketCompanies(db, filters, version),
    listViews(db),
    marketSizes(db, version),
    pppMarkets(db),
  ]);
  return cachedJson(req, { market: filters.market, markets: Object.fromEntries(sizes.map((m) => [m.market, m.companies])), ppp_loaded: ppp.includes(filters.market!), stats, ...list, views, jobs: jobs.rows, can_manage: s.user.role === "admin", run_cap: LIMITS.runCompanies });
}
