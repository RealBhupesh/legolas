import { createHash } from "node:crypto";
import { insertMany, newId, type Db } from "../db";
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
  TDLR_DATASET,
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
 * number of new rows.
 */
export async function storeSourceRecords(db: Db, source: string, rows: Array<{ id: string; data: unknown }>): Promise<number> {
  const latest = await db.query<{ external_id: string; content_hash: string }>(
    `SELECT DISTINCT ON (external_id) external_id, content_hash FROM source_records WHERE source=$1 ORDER BY external_id, fetched_at DESC`,
    [source],
  );
  const have = new Map(latest.rows.map((r) => [r.external_id, r.content_hash]));
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  const changed = unique.map((r) => ({ ...r, h: hash(r.data) })).filter((r) => have.get(r.id) !== r.h);
  await insertMany(
    db,
    "source_records",
    { id: "text", source: "text", external_id: "text", content_hash: "text", data: "jsonb" },
    changed.map((r) => ({ id: newId("sr_"), source, external_id: r.id, content_hash: r.h, data: r.data })),
  );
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

/** The last day any of these licenses is valid, as an ISO date. Null when one has no readable date. */
export function latestExpiry(licenses: LicenseRow[]): string | null {
  const dates = licenses.map((l) => /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(l.license_expiration_date_mmddccyy ?? "")).map((m) => (m ? `${m[3]}-${m[1]}-${m[2]}` : null));
  return dates.includes(null) ? null : (dates.sort().at(-1) ?? null);
}

const COMPANY_COLUMNS = {
  id: "text", display_name: "text", name_norm: "text", hq_state: "text", county: "text", hq_city: "text", address: "text", zip: "text",
  formed_on: "date", entity_type: "text", naics: "text", identity_keys: "jsonb", market_key: "text",
};
type CompanyRow = Record<keyof typeof COMPANY_COLUMNS, unknown> & { id: string };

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

  const existing = await db.query<KnownCompany & { market_key: string }>(
    `SELECT c.id, c.market_key, c.display_name AS name, COALESCE(m.active, false) AS active,
            COALESCE(c.identity_keys->'tx_ac_licenses', '[]'::jsonb) AS licenses,
            COALESCE(c.identity_keys->'tx_ac_license_holders', '[]'::jsonb) AS holders
     FROM companies c LEFT JOIN market_members m ON m.company_id = c.id AND m.market = $1 WHERE c.market_key IS NOT NULL`,
    [TX_HVAC],
  );
  const idByKey = new Map(existing.rows.map((r) => [r.market_key, r.id]));
  let created = 0;
  let sole = 0;
  const companies: CompanyRow[] = [];
  const unregistered: string[] = [];
  // Keyed by record: an id repeated in the source file links once, to its last company.
  const links = new Map<string, SourceLink>();
  const link = (l: SourceLink) => links.set(`${l.source}|${l.external_id}`, l);
  for (const g of groups.values()) {
    if (g.soleProprietor) sole++;
    const match = matches.get(g.key);
    const f = match?.row;
    let id = idByKey.get(g.key);
    if (!id) {
      id = newId("c_");
      created++;
    }
    companies.push({
      id,
      display_name: displayName(f?.taxpayer_name ?? g.name),
      name_norm: normalizeName(g.name),
      hq_state: "TX",
      county: g.county,
      hq_city: f?.taxpayer_city ? displayName(f.taxpayer_city) : null,
      address: f?.taxpayer_address ?? null,
      zip: f?.taxpayer_zip ?? null,
      formed_on: f?.sos_charter_date ? f.sos_charter_date.slice(0, 10) : null,
      entity_type: f?.taxpayer_organizational_type ?? null,
      naics: f?._621111?.trim() || null,
      identity_keys: {
        market: TX_HVAC,
        name: normalizeName(g.name),
        tx_ac_licenses: g.licenses.map((l) => l.license_number).sort((a, b) => Number(a) - Number(b)),
        tx_ac_license_holders: [...new Set(g.licenses.map((l) => l.owner_name).filter(Boolean))],
        tx_ac_classes: [...new Set(g.licenses.map((l) => licenseClass(l.license_subtype)).filter(Boolean))].sort(),
        tx_ac_expires: latestExpiry(g.licenses),
        sole_proprietor: g.soleProprietor,
        ...(f ? { tx_taxpayer_number: f.taxpayer_number, tx_sos_file_number: f.secretary_of_state_sos_or_coa_file_number ?? null } : {}),
      },
      market_key: g.key,
    });
    for (const l of g.licenses) link({ source: TDLR_SOURCE, external_id: l.license_number, company_id: id, match_basis: "license business name + county" });
    if (match) link({ source: FRANCHISE_SOURCE, external_id: match.row.taxpayer_number, company_id: id, match_basis: match.basis });
    else unregistered.push(id);
  }
  // An update keeps what a license file cannot know: the name the company was first filed under and its state.
  await insertMany(
    db,
    "companies",
    COMPANY_COLUMNS,
    companies,
    `ON CONFLICT (id) DO UPDATE SET display_name=EXCLUDED.display_name, county=EXCLUDED.county, hq_city=EXCLUDED.hq_city,
       address=EXCLUDED.address, zip=EXCLUDED.zip, formed_on=EXCLUDED.formed_on, entity_type=EXCLUDED.entity_type, naics=EXCLUDED.naics,
       identity_keys=(companies.identity_keys - 'tx_taxpayer_number' - 'tx_sos_file_number') || EXCLUDED.identity_keys,
       last_seen_at=now(), updated_at=now()`,
  );
  await db.query(`DELETE FROM company_sources WHERE source=$1 AND company_id = ANY($2::text[])`, [FRANCHISE_SOURCE, unregistered]);
  await linkSources(db, [...links.values()]);
  await insertMany(
    db,
    "market_members",
    { market: "text", company_id: "text" },
    companies.map((c) => ({ market: TX_HVAC, company_id: c.id })),
    "ON CONFLICT (market, company_id) DO UPDATE SET last_seen_at=now(), active=true",
  );
  // Companies whose licenses all disappeared from the current file are kept but marked inactive.
  const left = await db.query<{ company_id: string }>(
    `UPDATE market_members SET active=false WHERE market=$1 AND active AND last_seen_at < now() - interval '1 hour' RETURNING company_id`,
    [TX_HVAC],
  );
  const events = marketChanges(existing.rows, companies, left.rows.map((r) => r.company_id));
  await insertMany(
    db,
    "company_events",
    { id: "text", company_id: "text", kind: "text", source_url: "text", data: "jsonb", verification_status: "text" },
    events.map((e) => ({ ...e, id: newId("ev_"), source_url: `https://data.texas.gov/d/${TDLR_DATASET}`, verification_status: "public_record" })),
  );
  log(`${events.length} changes since the last import`);

  // Without fresh statistics Postgres plans the Market list for near-empty tables until autovacuum catches up.
  await db.exec("ANALYZE companies, market_members, company_sources, source_records");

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

interface KnownCompany {
  id: string;
  name: string;
  active: boolean;
  licenses: string[];
  holders: string[];
}

export type MarketEventKind = "market.joined" | "market.left" | "license.transferred" | "license.count_changed" | "license.holders_changed";

/**
 * What changed for each company between the last import and this one. The first import is the
 * starting point, so it reports nothing. A license that moves to another company's name is
 * reported as a transfer, because that is often how a sale or rename first shows in public records.
 */
export function marketChanges(before: KnownCompany[], now: CompanyRow[], leftIds: string[]) {
  const events: Array<{ company_id: string; kind: MarketEventKind; data: Record<string, unknown> }> = [];
  if (!before.some((c) => c.active)) return events;
  const known = new Map(before.map((c) => [c.id, c]));
  const heldBy = new Map(before.filter((c) => c.active).flatMap((c) => c.licenses.map((l) => [l, c] as const)));
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  for (const c of now) {
    const keys = c.identity_keys as { tx_ac_licenses: string[]; tx_ac_license_holders: string[] };
    const old = known.get(c.id);
    const from = new Map(keys.tx_ac_licenses.map((l) => heldBy.get(l)).filter((o) => o && o.id !== c.id).map((o) => [o!.id, o!.name]));
    if (from.size) {
      const licenses = keys.tx_ac_licenses.filter((l) => from.has(heldBy.get(l)?.id ?? ""));
      events.push({ company_id: c.id, kind: "license.transferred", data: { licenses, from: [...from].map(([id, name]) => ({ id, name })) } });
    } else if (!old?.active) {
      events.push({ company_id: c.id, kind: "market.joined", data: { licenses: keys.tx_ac_licenses, returned: !!old } });
    } else if (old.licenses.length !== keys.tx_ac_licenses.length) {
      events.push({ company_id: c.id, kind: "license.count_changed", data: { before: old.licenses.length, after: keys.tx_ac_licenses.length } });
    } else if (!same(old.holders, keys.tx_ac_license_holders)) {
      events.push({ company_id: c.id, kind: "license.holders_changed", data: { before: old.holders, after: keys.tx_ac_license_holders } });
    }
  }
  for (const id of leftIds) events.push({ company_id: id, kind: "market.left", data: { licenses: known.get(id)?.licenses ?? [] } });
  return events;
}

export interface SourceLink {
  source: string;
  external_id: string;
  company_id: string;
  match_basis: string;
}

/** Record which company each outside record belongs to. Each (source, external_id) must appear once. */
export function linkSources(db: Db, links: SourceLink[]): Promise<void> {
  return insertMany(
    db,
    "company_sources",
    { source: "text", external_id: "text", company_id: "text", match_basis: "text" },
    links,
    "ON CONFLICT (source, external_id) DO UPDATE SET company_id=EXCLUDED.company_id, match_basis=EXCLUDED.match_basis",
  );
}
