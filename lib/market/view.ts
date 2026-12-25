import type { Db } from "../db";
import { DEFAULT_MARKET, marketDef, type MarketId } from "./markets";

export interface MarketFilters {
  market?: MarketId;
  q?: string;
  /** A county, or a city in markets filed by city. */
  county?: string;
  website?: "yes" | "no" | "";
  kind?: "business" | "sole" | "";
  formedBefore?: number | null;
  /** Estimated revenue range in dollars; a company matches when its estimate overlaps it. */
  revenueMin?: number | null;
  revenueMax?: number | null;
  /** "ppp": only estimates from the company's own PPP loan; "any": any estimate shown as usable. */
  sizeBasis?: "ppp" | "any" | "";
  /** Sale signals at least this strong. Companies with a caution (already bought, maybe closed) never match. */
  signals?: "strong" | "some" | "";
  sort?: "licenses" | "size" | "signals";
  page?: number;
}

export const PAGE_SIZE = 50;
export const EXPORT_LIMIT = 25_000;

const CACHE_TTL_MS = 30_000;
let cache = { version: "", entries: new Map<string, { at: number; value: Promise<unknown> }>() };

/**
 * The page's totals scan the whole market, but it asks for them on every page turn and filter
 * change. `version` names the state of the market jobs that write these numbers, so a finished
 * job is never hidden by old ones; anything else that touches a company shows within 30 seconds.
 * A null version (a job is running, or the caller needs exact numbers) always reads the database.
 */
function cached<T>(version: string | null, key: string, load: () => Promise<T>): Promise<T> {
  if (version === null) return load();
  if (cache.version !== version || cache.entries.size > 500) cache = { version, entries: new Map() };
  const { entries } = cache;
  const hit = entries.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as Promise<T>;
  const value = load();
  entries.set(key, { at: Date.now(), value });
  value.catch(() => entries.delete(key));
  return value;
}

export function marketStats(db: Db, version: string | null = null, market: MarketId = DEFAULT_MARKET) {
  return cached(version, `stats ${market}`, () => readStats(db, market));
}

/** How many companies each market has, for switching between them. */
export function marketSizes(db: Db, version: string | null = null) {
  return cached(version, "sizes", async () => (await db.query<{ market: string; companies: number }>(`SELECT market, COUNT(*)::int AS companies FROM market_members WHERE active GROUP BY market`)).rows);
}

/** Companies are filed by county or by city. */
const areaColumn = (market: MarketId) => (marketDef(market).area === "county" ? "c.county" : "upper(c.hq_city)");

async function readStats(db: Db, market: MarketId) {
  const area = areaColumn(market);
  const [r, counties, model] = await Promise.all([
    db.query<{ companies: number } & Record<string, number | string | null>>(
      `SELECT COUNT(*)::int AS companies,
              COUNT(*) FILTER (WHERE c.sole_proprietor)::int AS sole_proprietors,
              COUNT(*) FILTER (WHERE c.identity_keys ? 'tx_taxpayer_number')::int AS with_registry,
              COUNT(*) FILTER (WHERE m.started_on IS NOT NULL)::int AS with_formed_on,
              COUNT(*) FILTER (WHERE c.website_checked_at IS NOT NULL)::int AS website_checked,
              COUNT(*) FILTER (WHERE c.primary_domain IS NOT NULL)::int AS with_website,
              COUNT(*) FILTER (WHERE c.phone IS NOT NULL)::int AS with_phone,
              COUNT(*) FILTER (WHERE m.license_count > 1)::int AS multi_license,
              COALESCE(SUM(m.license_count), 0)::int AS licenses,
              MAX(m.last_seen_at) AS last_import,
              COUNT(e.company_id) FILTER (WHERE e.method = 'ppp')::int AS with_ppp,
              COUNT(e.company_id) FILTER (WHERE e.method = 'model')::int AS with_model
       FROM companies c JOIN market_members m ON m.company_id = c.id AND m.market = $1 AND m.active
       LEFT JOIN size_estimates e ON e.company_id = c.id`,
      [market],
    ),
    db.query<{ county: string; n: number }>(
      `SELECT ${area} AS county, COUNT(*)::int AS n FROM companies c JOIN market_members m ON m.company_id = c.id AND m.market = $1 AND m.active
       WHERE ${area} IS NOT NULL GROUP BY 1 ORDER BY n DESC, 1`,
      [market],
    ),
    db.query(
      `SELECT fitted_at, n_train, n_test, within_50, baseline_within_50, range_coverage, passed FROM size_models WHERE market=$1 ORDER BY fitted_at DESC LIMIT 1`,
      [market],
    ),
  ]);
  return { ...r.rows[0], counties: counties.rows, size_model: model.rows[0] ?? null };
}

export async function marketCompanies(db: Db, f: MarketFilters, version: string | null = null, limit = PAGE_SIZE) {
  const where = ["m.market = $1", "m.active"];
  const market = f.market ?? DEFAULT_MARKET;
  const params: unknown[] = [market];
  const add = (sqlWithSlot: string, v: unknown) => {
    params.push(v);
    where.push(sqlWithSlot.replace("$?", `$${params.length}`));
  };
  const q = (f.q ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim();
  if (q) add("c.name_norm LIKE $?", `%${q}%`);
  if (f.county) add(`${areaColumn(market)} = $?`, f.county.toUpperCase());
  if (f.website === "yes") where.push("c.primary_domain IS NOT NULL");
  if (f.website === "no") where.push("c.primary_domain IS NULL");
  if (f.kind === "business") where.push("NOT c.sole_proprietor");
  if (f.kind === "sole") where.push("c.sole_proprietor");
  if (f.formedBefore) add(`m.started_on < $?::date`, `${f.formedBefore}-01-01`);
  // Size filters use only estimates worth acting on: PPP records, or a model that passed its check.
  const usable = f.sizeBasis === "ppp" ? "e.method = 'ppp'" : "e.confidence <> 'low confidence'";
  const needsSize = !!(f.sizeBasis || f.revenueMin || f.revenueMax);
  if (needsSize) where.push(usable);
  if (f.revenueMin) add("e.revenue_high >= $?", f.revenueMin);
  if (f.revenueMax) add("e.revenue_low <= $?", f.revenueMax);
  const needsSignals = !!f.signals;
  if (f.signals) where.push(f.signals === "strong" ? "g.tier = 'strong'" : "g.tier IS NOT NULL");
  const page = Math.max(0, (f.page ?? 1) - 1);
  const whereSql = where.join(" AND ");
  const members = "companies c JOIN market_members m ON m.company_id = c.id";
  const from = (size: boolean, signals: boolean) =>
    members + (size ? " LEFT JOIN size_estimates e ON e.company_id = c.id" : "") + (signals ? " LEFT JOIN sale_signals g ON g.company_id = c.id" : "");
  const order =
    f.sort === "size"
      ? "sqrt(e.revenue_low * e.revenue_high) DESC NULLS LAST, c.display_name, c.id"
      : f.sort === "signals"
        ? `CASE WHEN g.caution IS NULL THEN g.score END DESC NULLS LAST, m.started_on NULLS LAST, m.name, m.company_id`
        : `m.license_count DESC, m.started_on NULLS LAST, m.name, m.company_id`;
  const [total, rows] = await Promise.all([
    cached(version, JSON.stringify([whereSql, params]), () =>
      db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${from(needsSize, needsSignals)} WHERE ${whereSql}`, params),
    ),
    // Pick the page's ids first, then read the wide columns for those rows only.
    db.query(
      `WITH page AS (
         SELECT c.id, row_number() OVER (ORDER BY ${order}) AS pos FROM ${from(needsSize || f.sort === "size", needsSignals || f.sort === "signals")}
         WHERE ${whereSql} ORDER BY ${order} LIMIT ${limit} OFFSET ${page * limit}
       )
       SELECT c.id, c.display_name, c.county, c.hq_city, c.hq_state, c.address, c.zip, c.phone, m.started_on::text AS formed_on, c.entity_type, c.naics, c.primary_domain, c.website_url,
              c.website_checked_at, c.website_match->>'basis' AS website_basis,
              m.licenses, m.classes, m.holders, c.sole_proprietor,
              e.method AS size_method, e.confidence AS size_confidence, e.revenue_low, e.revenue_high, e.payroll, e.employees,
              e.basis_year, g.tier AS signal_tier, g.score AS signal_score, g.signals, g.caution AS signal_caution, EXISTS (SELECT 1 FROM shortlist s WHERE s.company_id = c.id) AS saved
       FROM page JOIN companies c ON c.id = page.id JOIN market_members m ON m.company_id = c.id AND m.market = $1 LEFT JOIN size_estimates e ON e.company_id = c.id
       LEFT JOIN sale_signals g ON g.company_id = c.id ORDER BY page.pos`,
      params,
    ),
  ]);
  return { total: Number(total.rows[0]?.n ?? 0), page: page + 1, page_size: limit, companies: rows.rows };
}
