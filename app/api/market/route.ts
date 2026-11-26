import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { json, requireSession } from "@/lib/http";
import { marketCompanies, marketStats } from "@/lib/market/view";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const p = req.nextUrl.searchParams;
  const db = await getDb();
  const website = p.get("website");
  const kind = p.get("kind");
  const stats = await marketStats(db);
  const list = await marketCompanies(db, {
    q: p.get("q")?.slice(0, 100) ?? "",
    county: p.get("county")?.slice(0, 40) ?? "",
    website: website === "yes" || website === "no" ? website : "",
    kind: kind === "business" || kind === "sole" ? kind : "",
    formedBefore: Number(p.get("formed_before")) || null,
    revenueMin: Number(p.get("revenue_min")) > 0 ? Number(p.get("revenue_min")) * 1e6 : null,
    revenueMax: Number(p.get("revenue_max")) > 0 ? Number(p.get("revenue_max")) * 1e6 : null,
    sizeBasis: p.get("size") === "ppp" || p.get("size") === "any" ? (p.get("size") as "ppp" | "any") : "",
    sort: p.get("sort") === "size" ? "size" : "licenses",
    page: Number(p.get("page")) || 1,
  });
  const jobs = await db.query(
    `SELECT kind, status, attempts, last_error, created_at, finished_at FROM jobs WHERE kind LIKE 'market.%' ORDER BY created_at DESC LIMIT 5`,
  );
  return json({ stats, ...list, jobs: jobs.rows, can_manage: s.user.role === "admin" });
}
