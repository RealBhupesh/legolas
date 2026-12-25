import { createHash } from "node:crypto";
import { insertMany, newId, type Db } from "../db";
import { normalizeName } from "../text";
import { DEFAULT_MARKET, marketDef, type MarketDef, type MarketId } from "./markets";
import type { LicenseRecord } from "./records";
import {
  countyFromCode,
  displayName,
  fetchFranchiseByNamePrefixes,
  fetchTexas,
  FRANCHISE_SOURCE,
  TDLR_DATASET,
  TDLR_SOURCE,
  type TexasTrade,
  texasRecord,
  type FranchiseRow,
} from "./texas";
import { fetchOregon, OR_DATASET, OR_SOURCE, oregonRecord } from "./oregon";
import { fetchWashington, WA_DATASET, WA_SOURCE, washingtonRecord } from "./washington";

export interface ImportStats {
  market: MarketId;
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

/** Where a market's licenses come from. */
function sourceOf(def: MarketDef): { source: string; page: string; fetch: () => Promise<LicenseRecord[]> } {
  if (def.state === "OR") return { source: OR_SOURCE, page: `https://data.oregon.gov/d/${OR_DATASET}`, fetch: async () => (await fetchOregon(def.trade)).map(oregonRecord) };
  if (def.state === "TX" && def.trade !== "hvac" && def.trade !== "electrical") throw new Error(`Texas has no ${def.trade} source`);
  return def.state === "TX"
    ? { source: TDLR_SOURCE[def.trade as TexasTrade], page: `https://data.texas.gov/d/${TDLR_DATASET}`, fetch: async () => (await fetchTexas(def.trade as TexasTrade)).map(texasRecord) }
    : { source: WA_SOURCE, page: `https://data.wa.gov/d/${WA_DATASET}`, fetch: async () => (await fetchWashington(def.trade)).map(washingtonRecord) };
}

function hash(data: unknown): string {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

/**
 * One company per (state, normalized business name, county or city). The place keeps two unrelated
 * "Comfort Air" firms in Houston and El Paso apart; a firm licensed in two places under the same
 * name becomes two records, which later website and registry matches can merge. The trade is not
 * part of the key: a firm holding both HVAC and electrical licenses is one company in two markets.
 */
export function marketKey(state: string, name: string, area: string | null): string | null {
  const n = normalizeName(name);
  if (n.length < 2) return null;
  return `${state.toLowerCase()}|${n}|${area ?? "OUT OF STATE"}`;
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
  area: string | null;
  licenses: LicenseRecord[];
  soleProprietor: boolean;
}

export function groupLicenses(rows: LicenseRecord[], state = "TX"): { groups: Map<string, Group>; droppedNoName: number } {
  const groups = new Map<string, Group>();
  let droppedNoName = 0;
  for (const r of rows) {
    const key = r.name ? marketKey(state, r.name, r.area) : null;
    if (!key) {
      droppedNoName++;
      continue;
    }
    const g = groups.get(key) ?? { key, name: r.name!, area: r.area, licenses: [], soleProprietor: true };
    g.licenses.push(r);
    // A group is a sole proprietor only if every license names a person as the business.
    g.soleProprietor = g.soleProprietor && r.sole;
    groups.set(key, g);
  }
  return { groups, droppedNoName };
}

export const COMMON_NAME_WORDS = new Set([
  "air", "aire", "heating", "heat", "cooling", "cool", "ac", "hvac", "hvacr", "mechanical", "service", "services", "company", "co",
  "conditioning", "conditioner", "refrigeration", "and", "the", "of", "texas", "tx", "plumbing", "plumber", "plumbers", "rooter", "drain", "roofing", "roof", "roofs", "exteriors", "construction", "enterprises",
  "enterprise", "systems", "system", "solutions", "comfort", "home", "homes", "energy", "contractors", "contractor", "group",
  "electric", "electrical", "washington", "wa", "oregon", "northwest", "nw", "repair", "repairs", "maintenance", "pro", "pros", "quality", "best", "star", "lone", "american",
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
 * left unlinked rather than guessed. `taken` holds taxpayers that another market's company has.
 */
export function matchFranchise(groups: Map<string, Group>, rows: FranchiseRow[], taken: ReadonlySet<string> = new Set()) {
  const byName = new Map<string, FranchiseRow[]>();
  for (const f of rows) {
    if ((f.taxpayer_state && f.taxpayer_state !== "TX") || taken.has(f.taxpayer_number)) continue;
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
    const inCounty = cands.filter((f) => countyFromCode(f.taxpayer_county_code) === g.area);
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
export function latestExpiry(licenses: Array<Pick<LicenseRecord, "expires">>): string | null {
  const dates = licenses.map((l) => l.expires);
  return dates.includes(null) ? null : (dates.sort().at(-1) ?? null);
}

const COMPANY_COLUMNS = {
  id: "text", display_name: "text", name_norm: "text", hq_state: "text", county: "text", hq_city: "text", address: "text", zip: "text",
  phone: "text", formed_on: "date", entity_type: "text", naics: "text", identity_keys: "jsonb", market_key: "text",
};
type CompanyRow = Record<keyof typeof COMPANY_COLUMNS, unknown> & { id: string };
const MEMBER_COLUMNS = {
  market: "text", company_id: "text", licenses: "jsonb", holders: "jsonb", classes: "jsonb", license_count: "int", expires_on: "date", licensed_since: "date",
};
interface MemberRow extends Record<keyof typeof MEMBER_COLUMNS, unknown> {
  company_id: string;
  licenses: string[];
  holders: string[];
}
/** Details a state may leave out. A firm in two markets keeps the ones the other market supplied. */
const SHARED = ["hq_city", "address", "zip", "phone", "formed_on", "entity_type", "naics"] as const;

/** Load every current license of one market, group them into companies, and record what changed. */
export async function importMarket(db: Db, market: MarketId = DEFAULT_MARKET, log: (line: string) => void = () => {}): Promise<ImportStats> {
  const def = marketDef(market);
  const from = sourceOf(def);
  log(`fetching ${def.records}`);
  const licenses = await from.fetch();
  log(`fetched ${licenses.length} licenses`);
  // An empty answer is a portal fault, and acting on it would mark every company as gone.
  if (!licenses.length) throw new Error(`The state's portal returned no ${def.records}. Nothing was changed.`);
  const licensesChanged = await storeSourceRecords(db, from.source, licenses.map((r) => ({ id: r.id, data: r.raw })));

  const { groups, droppedNoName } = groupLicenses(licenses, def.state);
  log(`${groups.size} companies from ${licenses.length} licenses (${droppedNoName} licenses without any name)`);

  type Existing = KnownCompany & { market_key: string; elsewhere: boolean } & Record<(typeof SHARED)[number], string | null> & { taxpayer: string | null };
  const existing = await db.query<Existing>(
    `SELECT c.id, c.market_key, c.display_name AS name, COALESCE(m.active, false) AS active,
            COALESCE(m.licenses, '[]'::jsonb) AS licenses, COALESCE(m.holders, '[]'::jsonb) AS holders,
            EXISTS (SELECT 1 FROM market_members o WHERE o.company_id = c.id AND o.market <> $1 AND o.active) AS elsewhere,
            c.hq_city, c.address, c.zip, c.phone, c.formed_on::text AS formed_on, c.entity_type, c.naics,
            c.identity_keys->>'tx_taxpayer_number' AS taxpayer
     FROM companies c LEFT JOIN market_members m ON m.company_id = c.id AND m.market = $1 WHERE c.market_key LIKE $2`,
    [market, `${def.state.toLowerCase()}|%`],
  );
  const known = new Map(existing.rows.map((r) => [r.market_key, r]));

  let matches: ReturnType<typeof matchFranchise>["matches"] = new Map();
  let ambiguous = 0;
  let franchiseRows = 0;
  if (def.state === "TX") {
    // Registry: only business names, not license holders trading under their own name.
    const names = [...groups.values()].filter((g) => !g.soleProprietor).map((g) => g.name);
    const franchise = await fetchFranchiseByNamePrefixes(names, 40, (done, total) => {
      if (done % 1000 < 40 || done === total) log(`registry lookup ${done}/${total} names`);
    });
    franchiseRows = franchise.length;
    const taken = new Set(existing.rows.filter((c) => c.elsewhere && c.taxpayer && !groups.has(c.market_key)).map((c) => c.taxpayer!));
    ({ matches, ambiguous } = matchFranchise(groups, franchise, taken));
    log(`registry: ${franchise.length} candidate rows, ${matches.size} matched, ${ambiguous} ambiguous left unlinked`);
    await storeSourceRecords(db, FRANCHISE_SOURCE, [...matches.values()].map((m) => ({ id: m.row.taxpayer_number, data: m.row })));
  }

  let created = 0;
  let sole = 0;
  const companies: CompanyRow[] = [];
  const members: MemberRow[] = [];
  const unregistered: string[] = [];
  // Keyed by record: an id repeated in the source file links once, to its last company.
  const links = new Map<string, SourceLink>();
  const link = (l: SourceLink) => links.set(`${l.source}|${l.external_id}`, l);
  const distinct = (xs: Array<string | null>) => [...new Set(xs.filter((x): x is string => !!x))];
  for (const g of groups.values()) {
    if (g.soleProprietor) sole++;
    const match = matches.get(g.key);
    const f = match?.row;
    const old = known.get(g.key);
    if (!old) created++;
    const id = old?.id ?? newId("c_");
    // The registry's address is the firm's filed one. Otherwise use the newest license's.
    const l = [...g.licenses].sort((a, b) => (b.expires ?? "").localeCompare(a.expires ?? ""))[0];
    const at = f?.taxpayer_address ? { city: f.taxpayer_city, address: f.taxpayer_address, zip: f.taxpayer_zip } : { city: l.city ?? f?.taxpayer_city, address: l.address, zip: l.zip ?? f?.taxpayer_zip };
    const row: CompanyRow = {
      id,
      display_name: displayName(f?.taxpayer_name ?? g.name),
      name_norm: normalizeName(g.name),
      hq_state: l.state,
      county: def.area === "county" ? g.area : null,
      hq_city: at.city ? displayName(at.city) : null,
      address: at.address ?? null,
      zip: at.zip ?? null,
      phone: l.phone ?? g.licenses.find((x) => x.phone)?.phone ?? null,
      formed_on: f?.sos_charter_date ? f.sos_charter_date.slice(0, 10) : null,
      entity_type: f?.taxpayer_organizational_type ?? l.entity,
      naics: f?._621111?.trim() || null,
      identity_keys: {
        name: normalizeName(g.name),
        sole_proprietor: g.soleProprietor,
        ...(f ? { tx_taxpayer_number: f.taxpayer_number, tx_sos_file_number: f.secretary_of_state_sos_or_coa_file_number ?? null } : {}),
      },
      market_key: g.key,
    };
    if (old?.elsewhere) for (const k of SHARED) row[k] ??= old[k];
    companies.push(row);
    const since = distinct(g.licenses.map((x) => x.since)).sort()[0] ?? null;
    const ids = distinct(g.licenses.map((x) => x.id)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    members.push({
      market,
      company_id: id,
      licenses: ids,
      holders: distinct(g.licenses.map((x) => x.holder)),
      classes: distinct(g.licenses.map((x) => x.class)).sort(),
      license_count: ids.length,
      expires_on: latestExpiry(g.licenses),
      licensed_since: since,
    });
    for (const x of g.licenses) link({ source: from.source, external_id: x.id, company_id: id, match_basis: `license business name + ${def.area}` });
    if (match) link({ source: FRANCHISE_SOURCE, external_id: match.row.taxpayer_number, company_id: id, match_basis: match.basis });
    else if (def.state === "TX") unregistered.push(id);
  }
  // An update keeps what a license file cannot know: the name the company was first filed under.
  await insertMany(
    db,
    "companies",
    COMPANY_COLUMNS,
    companies,
    `ON CONFLICT (id) DO UPDATE SET display_name=EXCLUDED.display_name, county=EXCLUDED.county, hq_city=EXCLUDED.hq_city, hq_state=EXCLUDED.hq_state,
       address=EXCLUDED.address, zip=EXCLUDED.zip, phone=EXCLUDED.phone, formed_on=EXCLUDED.formed_on, entity_type=EXCLUDED.entity_type, naics=EXCLUDED.naics,
       identity_keys=(companies.identity_keys - 'tx_taxpayer_number' - 'tx_sos_file_number') || EXCLUDED.identity_keys,
       last_seen_at=now(), updated_at=now()`,
  );
  await db.query(`DELETE FROM company_sources WHERE source=$1 AND company_id = ANY($2::text[])`, [FRANCHISE_SOURCE, unregistered]);
  await linkSources(db, [...links.values()]);
  await insertMany(
    db,
    "market_members",
    MEMBER_COLUMNS,
    members,
    `ON CONFLICT (market, company_id) DO UPDATE SET licenses=EXCLUDED.licenses, holders=EXCLUDED.holders, classes=EXCLUDED.classes,
       license_count=EXCLUDED.license_count, expires_on=EXCLUDED.expires_on, licensed_since=EXCLUDED.licensed_since, last_seen_at=now(), active=true`,
  );
  // Companies whose licenses all disappeared from the current file are kept but marked inactive.
  const present = members.map((m) => m.company_id);
  const left = await db.query<{ company_id: string }>(
    `UPDATE market_members SET active=false WHERE market=$1 AND active AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) AS p(id) WHERE p.id = company_id) RETURNING company_id`,
    [market, present],
  );
  // A firm in two markets may have gained details here that its other listing sorts by.
  await db.query(
    `UPDATE market_members m SET name = c.display_name, started_on = COALESCE(c.formed_on, m.licensed_since) FROM companies c
     WHERE c.id = m.company_id AND (m.name, m.started_on) IS DISTINCT FROM (c.display_name, COALESCE(c.formed_on, m.licensed_since))`,
  );
  const events = marketChanges(existing.rows, members, left.rows.map((r) => r.company_id));
  await insertMany(
    db,
    "company_events",
    { id: "text", company_id: "text", kind: "text", source_url: "text", data: "jsonb", verification_status: "text" },
    events.map((e) => ({ ...e, data: { ...e.data, market }, id: newId("ev_"), source_url: from.page, verification_status: "public_record" })),
  );
  log(`${events.length} changes since the last import`);

  // Without fresh statistics Postgres plans the Market list for near-empty tables until autovacuum catches up.
  await db.exec("ANALYZE companies, market_members, company_sources, source_records");

  const stats: ImportStats = {
    market,
    licenses: licenses.length,
    licenses_changed: licensesChanged,
    companies: groups.size,
    companies_new: created,
    sole_proprietors: sole,
    franchise_rows_fetched: franchiseRows,
    franchise_matched: matches.size,
    franchise_ambiguous: ambiguous,
    dropped_no_name: droppedNoName,
    out_of_state: companies.filter((c) => c.hq_state !== def.state || (def.area === "county" && !c.county)).length,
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
export function marketChanges(before: KnownCompany[], now: Array<Pick<MemberRow, "company_id" | "licenses" | "holders">>, leftIds: string[]) {
  const events: Array<{ company_id: string; kind: MarketEventKind; data: Record<string, unknown> }> = [];
  if (!before.some((c) => c.active)) return events;
  const known = new Map(before.map((c) => [c.id, c]));
  const heldBy = new Map(before.filter((c) => c.active).flatMap((c) => c.licenses.map((l) => [l, c] as const)));
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  for (const c of now) {
    const old = known.get(c.company_id);
    const from = new Map(c.licenses.map((l) => heldBy.get(l)).filter((o) => o && o.id !== c.company_id).map((o) => [o!.id, o!.name]));
    if (from.size) {
      const licenses = c.licenses.filter((l) => from.has(heldBy.get(l)?.id ?? ""));
      events.push({ company_id: c.company_id, kind: "license.transferred", data: { licenses, from: [...from].map(([id, name]) => ({ id, name })) } });
    } else if (!old?.active) {
      events.push({ company_id: c.company_id, kind: "market.joined", data: { licenses: c.licenses, returned: !!old } });
    } else if (old.licenses.length !== c.licenses.length) {
      events.push({ company_id: c.company_id, kind: "license.count_changed", data: { before: old.licenses.length, after: c.licenses.length } });
    } else if (!same(old.holders, c.holders)) {
      events.push({ company_id: c.company_id, kind: "license.holders_changed", data: { before: old.holders, after: c.holders } });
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
