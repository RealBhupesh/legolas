import type { Db } from "../db";
import { normalizeName } from "../text";
import { distinctiveName, linkSources, storeSourceRecords } from "./import";
import { isMarket, marketDef, type MarketId, type Trade } from "./markets";
import { normalizeCounty } from "./texas";

/**
 * SBA Paycheck Protection Program loan-level data (public FOIA release, data as of 2024-09-30).
 * Loans were sized at 2.5 × average monthly payroll, so each loan carries a payroll figure for
 * 2019 or 2020 and the headcount the borrower reported. It is an old reference point, never a
 * current figure. Borrowers who are individuals are redacted ("Exemption 6") by SBA.
 */
export const PPP_SOURCE = "sba_ppp";
const PPP_BASE = "https://data.sba.gov/sites/default/files/distribution/SBA-OCA-2022-07-001";
export const PPP_FILES = [
  "public_150k_plus_240930.csv",
  ...Array.from({ length: 12 }, (_, i) => `public_up_to_150k_${i + 1}_240930.csv`),
];

/** The columns kept from each loan row. */
export interface PppLoan {
  LoanNumber: string;
  DateApproved: string;
  ProcessingMethod: string; // PPP = first draw, PPS = second draw
  BorrowerName: string;
  BorrowerAddress: string;
  BorrowerCity: string;
  BorrowerState: string;
  BorrowerZip: string;
  InitialApprovalAmount: string;
  CurrentApprovalAmount: string;
  PAYROLL_PROCEED: string;
  JobsReported: string;
  NAICSCode: string;
  BusinessType: string;
  BusinessAgeDescription: string;
  ProjectCountyName: string;
  ForgivenessAmount: string;
}
const KEEP: (keyof PppLoan)[] = [
  "LoanNumber", "DateApproved", "ProcessingMethod", "BorrowerName", "BorrowerAddress", "BorrowerCity", "BorrowerState",
  "BorrowerZip", "InitialApprovalAmount", "CurrentApprovalAmount", "PAYROLL_PROCEED", "JobsReported", "NAICSCode",
  "BusinessType", "BusinessAgeDescription", "ProjectCountyName", "ForgivenessAmount",
];

/** Split one CSV record. Returns null while a quoted field is still open (record continues on the next line). */
export function splitCsvLine(line: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (q) return null;
  out.push(cur);
  return out;
}

function hasOddQuotes(line: string): boolean {
  let odd = false;
  for (let i = line.indexOf('"'); i >= 0; i = line.indexOf('"', i + 1)) odd = !odd;
  return odd;
}

/** 23822: plumbing, heating and air-conditioning contractors. 23821: electrical contractors. */
const TRADE_NAICS: Record<Trade, string> = { hvac: "23822", electrical: "23821" };
const filedAs = (l: PppLoan, trades: readonly Trade[]) => trades.some((t) => (l.NAICSCode ?? "").startsWith(TRADE_NAICS[t]));
const STATES = ["TX", "WA", "OR"];
/**
 * A name match alone could be a law office that shares a name with an HVAC shop, so a loan links
 * only when it was filed as construction (23), repair (811), building services (5617) or HVAC
 * wholesale (4237); a blank code is allowed.
 */
const LINKABLE_NAICS = /^(23|811|5617|4237|$)/;
const REDACTED = new Set(["exemption 6", "not available", ""]);

/** Keep a loan from a covered state if it was filed under a covered trade or carries a known company name. */
export function keepLoan(r: PppLoan, knownNames: Set<string>): boolean {
  if (!STATES.includes(r.BorrowerState)) return false;
  const n = normalizeName(r.BorrowerName ?? "");
  if (REDACTED.has(n)) return false;
  return filedAs(r, ["hvac", "electrical"]) || knownNames.has(n);
}

/**
 * Stream one file and call onRow for each kept loan. Lines from other states are skipped
 * before parsing, which keeps a 400 MB file to a minute or two.
 */
export async function streamPppFile(
  file: string,
  keep: (r: PppLoan) => boolean,
  onRow: (r: PppLoan) => void,
  progress: (bytes: number) => void = () => {},
): Promise<{ rows: number; kept: number }> {
  const res = await fetch(`${PPP_BASE}/${file}`);
  if (!res.ok || !res.body) throw new Error(`${file}: HTTP ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let header: string[] | null = null;
  let idx: number[] = [];
  let pending: string[] = [];
  let open = false;
  let rows = 0;
  let kept = 0;
  let bytes = 0;
  let lastReport = 0;
  const handle = (line: string) => {
    if (!header) {
      header = splitCsvLine(line.replace(/^﻿/, ""))!;
      idx = KEEP.map((k) => header!.indexOf(k));
      if (idx.some((i) => i < 0)) throw new Error(`${file}: unexpected columns`);
      return;
    }
    // A quoted field can span lines. Every line's quotes are counted, wanted or not: skipping one
    // would start the next line inside out and swallow the rest of the file.
    if (hasOddQuotes(line)) open = !open;
    if (open || pending.length) {
      pending.push(line);
      if (open) return;
    }
    const rec = pending.length ? pending.join("\n") : line;
    pending = [];
    rows++;
    if (!STATES.some((s) => rec.includes(`,${s},`))) return;
    const cells = splitCsvLine(rec);
    if (!cells) return;
    const r = Object.fromEntries(KEEP.map((k, j) => [k, (cells[idx[j]] ?? "").trim()])) as unknown as PppLoan;
    if (keep(r)) {
      kept++;
      onRow(r);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      handle(buf.slice(0, nl).replace(/\r$/, ""));
      buf = buf.slice(nl + 1);
    }
    if (bytes - lastReport > 50_000_000) {
      lastReport = bytes;
      progress(bytes);
    }
  }
  buf += dec.decode();
  if (buf.trim()) handle(buf.replace(/\r$/, ""));
  return { rows, kept };
}

export interface MarketName {
  id: string;
  names: string[]; // normalized: license name and, when matched, the registry name
  /** County in Texas, city elsewhere, as in the market. */
  area: string | null;
  state?: string;
  trades?: readonly Trade[];
  /** Trades under the license holder's own name: common personal names need stronger proof. */
  sole?: boolean;
}

/**
 * Link loans to companies by exact normalized name (legal suffixes ignored), using the same
 * rules as the registry: the loan's county (city outside Texas) must match, or the name must be distinctive and
 * belong to exactly one company statewide. A company may have several loans (first and second
 * draw); each loan links to at most one company. A company named after a person, or a loan in
 * another place, links only when the loan was filed under the company's own trade: a
 * hand-check found "Hector Garcia" loans filed as other trades, and a same-name repair shop in
 * another city.
 */
export function matchLoans(companies: MarketName[], loans: PppLoan[]) {
  const byName = new Map<string, MarketName[]>();
  const key = (state: string, name: string) => `${state}|${name}`;
  for (const c of companies)
    for (const n of new Set(c.names)) byName.set(key(c.state ?? "TX", n), [...(byName.get(key(c.state ?? "TX", n)) ?? []), c]);
  const links = new Map<string, { companyId: string; basis: string }>();
  let ambiguous = 0;
  let otherIndustry = 0;
  for (const l of loans) {
    const n = normalizeName(l.BorrowerName);
    const cands = byName.get(key(l.BorrowerState, n)) ?? [];
    if (!cands.length) continue;
    if (!LINKABLE_NAICS.test(l.NAICSCode ?? "")) {
      otherIndustry++;
      continue;
    }
    const area = l.BorrowerState === "TX" ? normalizeCounty(l.ProjectCountyName) : l.BorrowerCity.toUpperCase().trim();
    const same = cands.filter((c) => c.area && c.area === area);
    const ownTrade = (c: MarketName) => filedAs(l, c.trades ?? ["hvac"]);
    if (same.length === 1 && same[0].sole && !ownTrade(same[0])) {
      otherIndustry++;
    } else if (same.length === 1) {
      links.set(l.LoanNumber, { companyId: same[0].id, basis: `exact name + same ${l.BorrowerState === "TX" ? "county" : "city"}` });
    } else if (same.length === 0 && cands.length === 1 && !cands[0].sole && ownTrade(cands[0]) && distinctiveName(n)) {
      links.set(l.LoanNumber, { companyId: cands[0].id, basis: "exact distinctive name, only company statewide (the loan was filed in another place)" });
    } else ambiguous++;
  }
  return { links, ambiguous, otherIndustry };
}

export interface PppStats {
  files: number;
  rows_scanned: number;
  loans_kept: number;
  loans_changed: number;
  loans_linked: number;
  companies_with_loans: number;
  ambiguous: number;
  other_industry: number;
}

export async function loadMarketNames(db: Db): Promise<MarketName[]> {
  const r = await db.query<{ id: string; name_norm: string; display_name: string; county: string | null; city: string | null; sole: boolean; markets: string[] }>(
    `SELECT c.id, c.name_norm, c.display_name, c.county, upper(c.hq_city) AS city, c.sole_proprietor AS sole, jsonb_agg(m.market) AS markets
     FROM companies c JOIN market_members m ON m.company_id=c.id GROUP BY c.id`,
  );
  const defs = (c: { markets: string[] }) => c.markets.filter(isMarket).map((m) => marketDef(m));
  return r.rows.filter((c) => defs(c).length).map((c) => ({ id: c.id, state: defs(c)[0].state, trades: defs(c).map((d) => d.trade), area: defs(c)[0].area === "county" ? c.county : c.city, sole: c.sole, names: [c.name_norm, normalizeName(c.display_name)].filter((n) => n.length >= 2) }));
}

export async function importPpp(db: Db, log: (line: string) => void = () => {}, files: string[] = PPP_FILES): Promise<PppStats> {
  const companies = await loadMarketNames(db);
  const known = new Set(companies.flatMap((c) => c.names));
  const kept: PppLoan[] = [];
  let scanned = 0;
  // Three files at a time: the server is the bottleneck, not parsing.
  const queue = [...files];
  const worker = async () => {
    while (queue.length) {
      const f = queue.shift()!;
      log(`reading ${f}`);
      const s = await streamPppFile(f, (r) => keepLoan(r, known), (r) => kept.push(r), (b) => log(`${f}: ${Math.round(b / 1e6)} MB`));
      scanned += s.rows;
      log(`${f}: ${s.rows} loans, ${s.kept} kept`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const changed = await storeSourceRecords(db, PPP_SOURCE, kept.map((r) => ({ id: r.LoanNumber, data: r })));
  const link = await linkPpp(db, companies, kept);
  await db.query(`INSERT INTO app_state (key, value) SELECT $1, COALESCE(jsonb_agg(DISTINCT market), '[]'::jsonb) FROM market_members ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [COVERAGE]);
  const stats: PppStats = { files: files.length, rows_scanned: scanned, loans_kept: kept.length, loans_changed: changed, ...link };
  log(`PPP import done: ${JSON.stringify(stats)}`);
  return stats;
}

const COVERAGE = "ppp:markets";
/** Markets that were loaded when the loan files were last read. Others need them read again. */
export async function pppMarkets(db: Db): Promise<MarketId[]> {
  const r = await db.query<{ value: string[] }>(`SELECT value FROM app_state WHERE key=$1`, [COVERAGE]);
  if (r.rows[0]) return r.rows[0].value.filter(isMarket);
  // Read before there was a second market.
  return (await db.query(`SELECT 1 FROM source_records WHERE source=$1 LIMIT 1`, [PPP_SOURCE])).rows.length ? ["tx-hvac"] : [];
}

/** Link loans to companies, replacing earlier links. */
async function linkPpp(db: Db, companies: MarketName[], loans: PppLoan[]) {
  const { links, ambiguous, otherIndustry } = matchLoans(companies, loans);
  await db.query(`DELETE FROM company_sources WHERE source=$1`, [PPP_SOURCE]);
  await linkSources(db, [...links].map(([loan, l]) => ({ source: PPP_SOURCE, external_id: loan, company_id: l.companyId, match_basis: l.basis })));
  return {
    loans_linked: links.size,
    companies_with_loans: new Set([...links.values()].map((l) => l.companyId)).size,
    ambiguous,
    other_industry: otherIndustry,
  };
}

/** Re-link the loans already stored (after a new license import), without downloading again. */
export async function relinkPpp(db: Db, log: (line: string) => void = () => {}): Promise<PppStats> {
  const r = await db.query<{ data: PppLoan }>(
    `SELECT DISTINCT ON (external_id) data FROM source_records WHERE source=$1 ORDER BY external_id, fetched_at DESC`,
    [PPP_SOURCE],
  );
  const loans = r.rows.map((x) => x.data);
  const link = await linkPpp(db, await loadMarketNames(db), loans);
  const stats: PppStats = { files: 0, rows_scanned: 0, loans_kept: loans.length, loans_changed: 0, ...link };
  log(`PPP re-link done: ${JSON.stringify(stats)}`);
  return stats;
}
