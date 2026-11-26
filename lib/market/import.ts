import { createHash } from "node:crypto";
import { newId, type Db } from "../db";
import { normalizeName } from "../text";
import {
  countyFromCode,
  displayName,
  fetchAcContractorLicenses,
  fetchFranchiseByNamePrefixes,
  FRANCHISE_SOURCE,
  licenseClass,
  looksLikePersonName,
  normalizeCounty,
  parseMmDdYyyy,
  TDLR_SOURCE,
  type FranchiseRow,
  type LicenseRow,
} from "./texas";

export const TX_HVAC = "tx-hvac";

export interface ImportStats {
  licenses: number;
  licenses_changed: number;
  companies: number;
  companies_new: number;
  sole_proprietors: number;
  franchise_rows_fetched: number;
  franchise_matched: number;
  franchise_ambiguous: number;
  dropped_no_name: number;
  out_of_state: number;
}

function hash(data: unknown): string {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

/**
 * One company per (normalized business name, county). The county keeps two unrelated
 * "Comfort Air" firms in Houston and El Paso apart; a firm licensed in two counties under the
 * same name becomes two records, which later website and registry matches can merge.
 */
export function marketKey(name: string, county: string | null): string | null {
  const n = normalizeName(name);
  if (n.length < 2) return null;
  return `${TX_HVAC}|${n}|${county ?? "OUT OF STATE"}`;
}

/**
 * Append a source record only when its content changed since the last fetch. Returns the
 * number of new rows. Batched so 20,000 records take a handful of queries.
 */
export async function storeSourceRecords(db: Db, source: string, rows: Array<{ id: string; data: unknown }>): Promise<number> {
  const latest = await db.query<{ external_id: string; content_hash: string }>(
    `SELECT DISTINCT ON (external_id) external_id, content_hash FROM source_records WHERE source=$1 ORDER BY external_id, fetched_at DESC`,
    [source],
  );
  const have = new Map(latest.rows.map((r) => [r.external_id, r.content_hash]));
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  const changed = unique.map((r) => ({ ...r, h: hash(r.data) })).filter((r) => have.get(r.id) !== r.h);
  for (let i = 0; i < changed.length; i += 500) {
    const chunk = changed.slice(i, i + 500);
    const params: unknown[] = [];
    const values = chunk.map((r, j) => {
      params.push(newId("sr_"), source, r.id, r.h, JSON.stringify(r.data));
      const b = j * 5;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5})`;
    });
    await db.query(`INSERT INTO source_records (id, source, external_id, content_hash, data) VALUES ${values.join(",")}`, params);
  }
  return changed.length;
}

interface Group {
  key: string;
  name: string;
  county: string | null;
  licenses: LicenseRow[];
  soleProprietor: boolean;
}

export function groupLicenses(rows: LicenseRow[]): { groups: Map<string, Group>; droppedNoName: number } {
  const groups = new Map<string, Group>();
  let droppedNoName = 0;
  for (const r of rows) {
    const rawName = (r.business_name || r.owner_name || "").trim();
    const county = normalizeCounty(r.business_county ?? r.mailing_address_county);
    const key = rawName ? marketKey(rawName, county) : null;
    if (!key) {
      droppedNoName++;
      continue;
    }
    const g = groups.get(key) ?? { key, name: rawName, county, licenses: [], soleProprietor: true };
    g.licenses.push(r);
    // A group is a sole proprietor only if every license names the holder as the business.
    g.soleProprietor = g.soleProprietor && looksLikePersonName(rawName, r.owner_name);
    groups.set(key, g);
  }
  return { groups, droppedNoName };
}

export const COMMON_NAME_WORDS = new Set([
  "air", "aire", "heating", "heat", "cooling", "cool", "ac", "hvac", "hvacr", "mechanical", "service", "services", "company", "co",
  "conditioning", "conditioner", "refrigeration", "and", "the", "of", "texas", "tx", "plumbing", "construction", "enterprises",
  "enterprise", "systems", "system", "solutions", "comfort", "home", "homes", "energy", "contractors", "contractor", "group",
  "electric", "electrical", "repair", "repairs", "maintenance", "pro", "pros", "quality", "best", "star", "lone", "american",
  "general", "commercial", "residential", "climate", "control", "controls", "total", "first", "all", "one", "us", "usa",
]);

/** Distinctive enough to link across counties: two uncommon words, or one uncommon word of 7+ letters. */
export function distinctiveName(name: string): boolean {
  const rare = normalizeName(name)
    .split(" ")
    .filter((t) => t.length >= 3 && !COMMON_NAME_WORDS.has(t));
  return rare.length >= 2 || rare.some((t) => t.length >= 7);
}

/**
 * Franchise matches, by exact normalized name (legal suffixes ignored):
 *  1. the same county; or
 *  2. a different county only when the name is distinctive, no other license group shares it,
 *     and exactly one taxpayer has it.
 * One taxpayer links to at most one company, and a same-county claim wins. Anything else is
 * left unlinked rather than guessed.
 */
export function matchFranchise(groups: Map<string, Group>, rows: FranchiseRow[]) {
  const byName = new Map<string, FranchiseRow[]>();
  for (const f of rows) {
    if (f.taxpayer_state && f.taxpayer_state !== "TX") continue;
    const n = normalizeName(f.taxpayer_name);
    byName.set(n, [...(byName.get(n) ?? []), f]);
  }
  const groupsPerName = new Map<string, number>();
  for (const g of groups.values()) groupsPerName.set(normalizeName(g.name), (groupsPerName.get(normalizeName(g.name)) ?? 0) + 1);

  const matches = new Map<string, { row: FranchiseRow; basis: string }>();
  const claimed = new Set<string>();
  const active = (xs: FranchiseRow[]) => xs.filter((f) => f.right_to_transact_business_code === "A");
  const pick = (xs: FranchiseRow[]) => (active(xs).length === 1 ? active(xs)[0] : xs.length === 1 ? xs[0] : null);
  let ambiguous = 0;
  const eligible = [...groups.values()].filter((g) => !g.soleProprietor && (byName.get(normalizeName(g.name)) ?? []).length);

  // Pass 1: same county.
  const crossCounty: Group[] = [];
  for (const g of eligible) {
    const cands = byName.get(normalizeName(g.name))!;
    const inCounty = cands.filter((f) => countyFromCode(f.taxpayer_county_code) === g.county);
    const row = pick(inCounty);
    if (row && !claimed.has(row.taxpayer_number)) {
      matches.set(g.key, { row, basis: "exact name + same county" });
      claimed.add(row.taxpayer_number);
    } else if (inCounty.length) ambiguous++;
    else crossCounty.push(g);
  }
  // Pass 2: other counties, strict.
  for (const g of crossCounty) {
    const n = normalizeName(g.name);
    const cands = byName.get(n)!;
    const row = cands.length === 1 ? cands[0] : null;
    if (row && !claimed.has(row.taxpayer_number) && groupsPerName.get(n) === 1 && distinctiveName(g.name)) {
      matches.set(g.key, { row, basis: "exact distinctive name, only taxpayer statewide (registry address in another county)" });
      claimed.add(row.taxpayer_number);
    } else ambiguous++;
  }
  return { matches, ambiguous };
}

export async function importTexasHvac(db: Db, log: (line: string) => void = () => {}): Promise<ImportStats> {
  log("fetching A/C contractor licenses from data.texas.gov");
  const licenses = await fetchAcContractorLicenses();
  log(`fetched ${licenses.length} licenses`);
  const licensesChanged = await storeSourceRecords(
    db,
    TDLR_SOURCE,
    licenses.map((r) => ({ id: r.license_number, data: r })),
  );

  const { groups, droppedNoName } = groupLicenses(licenses);
  log(`${groups.size} companies from ${licenses.length} licenses (${droppedNoName} licenses without any name)`);

  // Registry: only business names, not license holders trading under their own name.
  const names = [...groups.values()].filter((g) => !g.soleProprietor).map((g) => g.name);
  const franchise = await fetchFranchiseByNamePrefixes(names, 40, (done, total) => {
    if (done % 1000 < 40 || done === total) log(`registry lookup ${done}/${total} names`);
  });
  const { matches, ambiguous } = matchFranchise(groups, franchise);
  log(`registry: ${franchise.length} candidate rows, ${matches.size} matched, ${ambiguous} ambiguous left unlinked`);
  await storeSourceRecords(
    db,
    FRANCHISE_SOURCE,
    [...matches.values()].map((m) => ({ id: m.row.taxpayer_number, data: m.row })),
  );

  const existing = await db.query<{ id: string; market_key: string }>(`SELECT id, market_key FROM companies WHERE market_key IS NOT NULL`);
  const idByKey = new Map(existing.rows.map((r) => [r.market_key, r.id]));
  let created = 0;
  let sole = 0;
  for (const g of groups.values()) {
    if (g.soleProprietor) sole++;
    const f = matches.get(g.key)?.row;
    const classes = [...new Set(g.licenses.map((l) => licenseClass(l.license_subtype)).filter(Boolean))].sort();
    const keys = {
      market: TX_HVAC,
      name: normalizeName(g.name),
      tx_ac_licenses: g.licenses.map((l) => l.license_number).sort((a, b) => Number(a) - Number(b)),
      tx_ac_license_holders: [...new Set(g.licenses.map((l) => l.owner_name).filter(Boolean))],
      tx_ac_classes: classes,
      sole_proprietor: g.soleProprietor,
      ...(f ? { tx_taxpayer_number: f.taxpayer_number, tx_sos_file_number: f.secretary_of_state_sos_or_coa_file_number ?? null } : {}),
    };
    const fields = {
      display_name: displayName(f?.taxpayer_name ?? g.name),
      county: g.county,
      hq_city: f?.taxpayer_city ? displayName(f.taxpayer_city) : null,
      address: f?.taxpayer_address ?? null,
      zip: f?.taxpayer_zip ?? null,
      formed_on: f?.sos_charter_date ? f.sos_charter_date.slice(0, 10) : null,
      entity_type: f?.taxpayer_organizational_type ?? null,
      naics: f?._621111?.trim() || null,
    };
    let id = idByKey.get(g.key);
    if (id) {
      await db.query(
        `UPDATE companies SET display_name=$2, county=$3, hq_city=$4, address=$5, zip=$6,
           formed_on=$7::date, entity_type=$8, naics=$9,
           identity_keys = (identity_keys - 'tx_taxpayer_number' - 'tx_sos_file_number') || $10::jsonb, last_seen_at=now(), updated_at=now()
         WHERE id=$1`,
        [id, fields.display_name, fields.county, fields.hq_city, fields.address, fields.zip, fields.formed_on, fields.entity_type, fields.naics, JSON.stringify(keys)],
      );
    } else {
      id = newId("c_");
      created++;
      await db.query(
        `INSERT INTO companies (id, display_name, name_norm, hq_state, county, hq_city, address, zip, formed_on, entity_type, naics, identity_keys, market_key)
         VALUES ($1,$2,$3,'TX',$4,$5,$6,$7,$8::date,$9,$10,$11,$12)`,
        [id, fields.display_name, normalizeName(g.name), fields.county, fields.hq_city, fields.address, fields.zip, fields.formed_on, fields.entity_type, fields.naics, JSON.stringify(keys), g.key],
      );
      idByKey.set(g.key, id);
    }
    if (!f) await db.query(`DELETE FROM company_sources WHERE company_id=$1 AND source=$2`, [id, FRANCHISE_SOURCE]);
    await linkSources(db, id, [
      ...g.licenses.map((l) => ({ source: TDLR_SOURCE, external_id: l.license_number, basis: "license business name + county" })),
      ...(f ? [{ source: FRANCHISE_SOURCE, external_id: f.taxpayer_number, basis: matches.get(g.key)!.basis }] : []),
    ]);
    await db.query(
      `INSERT INTO market_members (market, company_id) VALUES ($1,$2)
       ON CONFLICT (market, company_id) DO UPDATE SET last_seen_at=now(), active=true`,
      [TX_HVAC, id],
    );
  }
  // Companies whose licenses all disappeared from the current file are kept but marked inactive.
  await db.query(`UPDATE market_members SET active=false WHERE market=$1 AND last_seen_at < now() - interval '1 hour'`, [TX_HVAC]);

  const stats: ImportStats = {
    licenses: licenses.length,
    licenses_changed: licensesChanged,
    companies: groups.size,
    companies_new: created,
    sole_proprietors: sole,
    franchise_rows_fetched: franchise.length,
    franchise_matched: matches.size,
    franchise_ambiguous: ambiguous,
    dropped_no_name: droppedNoName,
    out_of_state: [...groups.values()].filter((g) => !g.county).length,
  };
  log(`import done: ${JSON.stringify(stats)}`);
  return stats;
}

async function linkSources(db: Db, companyId: string, links: Array<{ source: string; external_id: string; basis: string }>) {
  for (let i = 0; i < links.length; i += 200) {
    const chunk = links.slice(i, i + 200);
    const params: unknown[] = [];
    const values = chunk.map((l, j) => {
      params.push(l.source, l.external_id, companyId, l.basis);
      const b = j * 4;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4})`;
    });
    await db.query(
      `INSERT INTO company_sources (source, external_id, company_id, match_basis) VALUES ${values.join(",")}
       ON CONFLICT (source, external_id) DO UPDATE SET company_id=EXCLUDED.company_id, match_basis=EXCLUDED.match_basis`,
      params,
    );
  }
}
