import type { Db } from "./index";

export interface LinkedCompany {
  id: string;
  display_name: string;
  hq_city: string | null;
  hq_state: string | null;
  reasons: string[];
}
export interface SimilarCompany {
  id: string;
  display_name: string;
  hq_city: string | null;
  county: string | null;
  started: number | null;
  license_count: number;
  revenue_low: number | null;
  revenue_high: number | null;
}
/** A detail this many other firms share belongs to an agent, a shared office or a common name. */
const TOO_COMMON = 5;

/** Companies that share a phone number, address or license holder with this one, and those most like it. */
export async function relatedCompanies(db: Db, id: string): Promise<{ linked: LinkedCompany[]; similar: SimilarCompany[] } | null> {
  const me = (
    await db.query<{ phone: string | null; address: string | null; zip: string | null; hq_state: string | null }>(`SELECT phone, address, zip, hq_state FROM companies WHERE id=$1`, [id])
  ).rows[0];
  if (!me) return null;
  const holders = [...new Set((await db.query<{ holders: string[] }>(`SELECT holders FROM market_members WHERE company_id=$1`, [id])).rows.flatMap((r) => r.holders))];
  type Hit = Omit<LinkedCompany, "reasons"> & { via: string };
  const pick = `c.id, c.display_name, c.hq_city, c.hq_state`;
  const [phone, address, people, similar] = await Promise.all([
    me.phone ? db.query<Hit>(`SELECT ${pick}, 'Same phone number' AS via FROM companies c WHERE c.phone=$1 AND c.id<>$2 LIMIT ${TOO_COMMON + 1}`, [me.phone, id]) : null,
    me.address && me.zip
      ? db.query<Hit>(`SELECT ${pick}, 'Same address' AS via FROM companies c WHERE c.zip=$1 AND c.address=$2 AND c.id<>$3 LIMIT ${TOO_COMMON + 1}`, [me.zip, me.address, id])
      : null,
    Promise.all(
      holders.slice(0, 10).map((h) =>
        db.query<Hit>(
          `SELECT DISTINCT ${pick}, $2::text AS via FROM market_members m JOIN companies c ON c.id = m.company_id
           WHERE m.holders @> jsonb_build_array($2::text) AND c.id<>$1 AND c.hq_state IS NOT DISTINCT FROM $3 LIMIT ${TOO_COMMON + 1}`,
          [id, h, me.hq_state],
        ),
      ),
    ),
    db.query<SimilarCompany>(
      `WITH me AS (
         SELECT m.market, m.license_count, m.started_on, c.county, c.hq_city, e.revenue_low
         FROM market_members m JOIN companies c ON c.id = m.company_id
         LEFT JOIN size_estimates e ON e.company_id = c.id AND e.confidence <> 'low confidence'
         WHERE m.company_id=$1 ORDER BY m.active DESC, m.started_on, m.market LIMIT 1
       )
       SELECT c.id, c.display_name, c.hq_city, c.county, EXTRACT(YEAR FROM m.started_on)::int AS started, m.license_count, e.revenue_low, e.revenue_high
       FROM me JOIN market_members m ON m.market = me.market AND m.active
       JOIN companies c ON c.id = m.company_id AND c.id <> $1 AND NOT c.sole_proprietor
            AND CASE WHEN me.county IS NOT NULL THEN c.county = me.county ELSE c.hq_city = me.hq_city END
       LEFT JOIN size_estimates e ON e.company_id = c.id AND e.confidence <> 'low confidence'
       LEFT JOIN sale_signals s ON s.company_id = c.id
       WHERE s.caution IS NULL
       ORDER BY COALESCE(ABS(m.started_on - me.started_on) / 3650.0, 1) + ABS(m.license_count - me.license_count) / 3.0
              + CASE WHEN me.revenue_low > 0 THEN COALESCE(ABS(LN(NULLIF(e.revenue_low, 0) / me.revenue_low)), 1.5) ELSE 0 END, c.id
       LIMIT 5`,
      [id],
    ),
  ]);
  const linked = new Map<string, LinkedCompany>();
  for (const r of [phone, address, ...people]) {
    if (!r || r.rows.length > TOO_COMMON) continue;
    for (const { via, ...c } of r.rows) {
      const seen = linked.get(c.id) ?? { ...c, reasons: [] };
      seen.reasons.push(via);
      linked.set(c.id, seen);
    }
  }
  return { linked: [...linked.values()].sort((a, b) => b.reasons.length - a.reasons.length || a.display_name.localeCompare(b.display_name)), similar: similar.rows };
}
