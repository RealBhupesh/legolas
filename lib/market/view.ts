import type { Db } from "../db";
import { TX_HVAC } from "./import";

export interface MarketFilters {
  q?: string;
  county?: string;
  website?: "yes" | "no" | "";
  kind?: "business" | "sole" | "";
  formedBefore?: number | null;
  page?: number;
}

export const PAGE_SIZE = 50;

const SOLE = "COALESCE((c.identity_keys->>'sole_proprietor')::boolean, false)";
const LICENSE_COUNT = "jsonb_array_length(COALESCE(c.identity_keys->'tx_ac_licenses', '[]'::jsonb))";

export async function marketStats(db: Db) {
  const r = await db.query<Record<string, number | string | null>>(
    `SELECT COUNT(*)::int AS companies,
            COUNT(*) FILTER (WHERE ${SOLE})::int AS sole_proprietors,
            COUNT(*) FILTER (WHERE c.identity_keys ? 'tx_taxpayer_number')::int AS with_registry,
            COUNT(*) FILTER (WHERE c.formed_on IS NOT NULL)::int AS with_formed_on,
            COUNT(*) FILTER (WHERE c.website_checked_at IS NOT NULL)::int AS website_checked,
            COUNT(*) FILTER (WHERE c.primary_domain IS NOT NULL)::int AS with_website,
            COUNT(*) FILTER (WHERE ${LICENSE_COUNT} > 1)::int AS multi_license,
            COALESCE(SUM(${LICENSE_COUNT}), 0)::int AS licenses,
            (SELECT MAX(fetched_at) FROM source_records WHERE source = 'tx_tdlr_ac_contractor') AS last_import
     FROM companies c JOIN market_members m ON m.company_id = c.id AND m.market = $1 AND m.active`,
    [TX_HVAC],
  );
  const counties = await db.query<{ county: string; n: number }>(
    `SELECT c.county, COUNT(*)::int AS n FROM companies c JOIN market_members m ON m.company_id = c.id AND m.market = $1 AND m.active
     WHERE c.county IS NOT NULL GROUP BY c.county ORDER BY n DESC`,
    [TX_HVAC],
  );
  return { ...r.rows[0], counties: counties.rows };
}

export async function marketCompanies(db: Db, f: MarketFilters) {
  const where = ["m.market = $1", "m.active"];
  const params: unknown[] = [TX_HVAC];
  const add = (sqlWithSlot: string, v: unknown) => {
    params.push(v);
    where.push(sqlWithSlot.replace("$?", `$${params.length}`));
  };
  const q = (f.q ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim();
  if (q) add("c.name_norm LIKE $?", `%${q}%`);
  if (f.county) add("c.county = $?", f.county.toUpperCase());
  if (f.website === "yes") where.push("c.primary_domain IS NOT NULL");
  if (f.website === "no") where.push("c.primary_domain IS NULL");
  if (f.kind === "business") where.push(`NOT ${SOLE}`);
  if (f.kind === "sole") where.push(SOLE);
  if (f.formedBefore) add("c.formed_on < $?::date", `${f.formedBefore}-01-01`);
  const page = Math.max(0, (f.page ?? 1) - 1);
  const whereSql = where.join(" AND ");
  const total = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM companies c JOIN market_members m ON m.company_id = c.id WHERE ${whereSql}`, params);
  const rows = await db.query(
    `SELECT c.id, c.display_name, c.county, c.hq_city, c.zip, c.formed_on, c.entity_type, c.naics, c.primary_domain, c.website_url,
            c.website_checked_at, c.website_match->>'basis' AS website_basis,
            c.identity_keys->'tx_ac_licenses' AS licenses, c.identity_keys->'tx_ac_classes' AS classes,
            c.identity_keys->'tx_ac_license_holders' AS holders, ${SOLE} AS sole_proprietor
     FROM companies c JOIN market_members m ON m.company_id = c.id
     WHERE ${whereSql}
     ORDER BY ${LICENSE_COUNT} DESC, c.formed_on NULLS LAST, c.display_name
     LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}`,
    params,
  );
  return { total: Number(total.rows[0]?.n ?? 0), page: page + 1, page_size: PAGE_SIZE, companies: rows.rows };
}
