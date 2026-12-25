import { createHash } from "node:crypto";
import { insertMany, newId, type Db } from "../db";
import { normalizeName } from "../text";
import type { EstimatedSize, MarginBenchmark } from "../types";
import { distinctiveName } from "./import";
import { DEFAULT_MARKET, MARKET_IDS, marketDef, TRADES, type MarketId, type Trade } from "./markets";
import { PPP_SOURCE, type PppLoan } from "./ppp";

/**
 * Size estimates for market companies. Two methods, both shown as a range with the method beside it:
 *
 *  - "ppp": the company's own PPP loan. Loans were 2.5 × average monthly payroll, so
 *    payroll ≈ loan × 12 / 2.5. Revenue = payroll ÷ the industry's payroll share of revenue.
 *    It describes 2019–20, not today.
 *  - "model": for companies without a loan, a small regression from public-record signals
 *    (licenses, firm age, entity type, website) fitted on the companies that have one, and
 *    checked on a held-back fifth of them. If it does not reach the plan's bar (70% within ±50%),
 *    no model estimates are stored: a model that cannot beat its check should not print numbers.
 *    The check's result is always recorded in size_models.
 *
 * Estimates are never facts: they live in their own table and their own scoring tier.
 */

/**
 * Industry ratios, U.S. totals. Plumbing and HVAC (NAICS 238220): $298B receipts and 1.17M
 * employees in 2022, payroll $80B in 2022 and $90B in 2023. Electrical (238210): $249B and 0.97M,
 * payroll $69B and $78B. Both come to 27–31% of receipts and about $255k per employee, so one
 * pair of ranges covers both.
 */
const RATIOS = { payrollShareLow: 0.25, payrollShareHigh: 0.35, revenuePerEmployeeLow: 200_000, revenuePerEmployeeHigh: 300_000 };
const census = (naics: string) => `U.S. Census Bureau, NAICS ${naics}: 2022 Economic Census receipts and employees; 2023 County Business Patterns payroll`;
export const SIZE_BENCHMARKS: Record<Trade, typeof RATIOS & { source: string; source_url: string }> = {
  hvac: { ...RATIOS, source: census("238220"), source_url: "https://data.census.gov/profile/238220_-_Plumbing,_heating,_and_air-conditioning_contractors?g=010XX00US&codeset=naics%7E238220" },
  electrical: { ...RATIOS, source: census("238210"), source_url: "https://data.census.gov/profile?g=010XX00US&codeset=naics%7E238210" },
  plumbing: { ...RATIOS, source: census("238220"), source_url: "https://data.census.gov/profile/238220_-_Plumbing,_heating,_and_air-conditioning_contractors?g=010XX00US&codeset=naics%7E238220" },
  // Roofers subcontract more of the work: $69.9B receipts, $13.5B payroll and 217,014 employees in 2022,
  // so payroll is 19% of receipts and receipts are $322k per employee.
  roofing: {
    payrollShareLow: 0.17, payrollShareHigh: 0.24, revenuePerEmployeeLow: 260_000, revenuePerEmployeeHigh: 380_000,
    source: "U.S. Census Bureau, NAICS 238160: 2022 Economic Census receipts, payroll and employees",
    source_url: "https://www2.census.gov/programs-surveys/economic-census/data/2022/sector23/EC2223BASIC.zip",
  },
};
export const PPP_PAYROLL_MULTIPLE = 12 / 2.5;
/** Self-employed (Schedule C) first-draw maximum: $100k ÷ 12 × 2.5. */
const SCHEDULE_C_CAP = 20_833;
/** Payroll above $100k per employee was not counted. */
const PER_EMPLOYEE_CAP = 100_000;
/** The plan's exit check: 70% of held-back estimates within ±50%. */
export const PASS_SHARE = 0.7;

export type SizeMethod = "ppp" | "model";
export type SizeConfidence = "payroll record" | "model checked" | "low confidence";

export interface SizeEstimate {
  company_id: string;
  method: SizeMethod;
  confidence: SizeConfidence;
  revenue_low: number;
  revenue_high: number;
  payroll: number | null;
  employees: number | null;
  basis_year: number | null;
  detail: Record<string, unknown>;
}

const num = (s: string | undefined) => {
  const v = Number(String(s ?? "").replace(/[$,]/g, ""));
  return Number.isFinite(v) ? v : 0;
};
const round = (v: number, to = 1000) => Math.round(v / to) * to;

/** Estimate from the company's own PPP loans, or null if none is usable. */
export function pppEstimate(companyId: string, loans: PppLoan[], trade: Trade = "hvac"): SizeEstimate | null {
  const usable = loans
    .map((l) => ({ l, amount: Math.max(num(l.InitialApprovalAmount), num(l.CurrentApprovalAmount)) }))
    .filter((x) => x.amount >= 1000);
  if (!usable.length) return null;
  // First-draw loans (2019 payroll for most borrowers) are preferred; then the larger loan.
  usable.sort((a, b) => Number(b.l.ProcessingMethod === "PPP") - Number(a.l.ProcessingMethod === "PPP") || b.amount - a.amount);
  const { l, amount } = usable[0];
  const payroll = Math.round(amount * PPP_PAYROLL_MULTIPLE);
  const jobs = Math.round(num(l.JobsReported)) || null;
  const flags: string[] = [];
  if (amount >= 20_000 && amount <= SCHEDULE_C_CAP + 1 && (jobs ?? 1) <= 1) flags.push("at the self-employed loan cap: payroll at least this");
  if (jobs && payroll / jobs >= PER_EMPLOYEE_CAP * 0.99) flags.push("at the $100k-per-employee cap: payroll at least this");
  const b = SIZE_BENCHMARKS[(Object.keys(TRADES) as Trade[]).find((t) => l.NAICSCode?.startsWith(TRADES[t].naics)) ?? trade];
  let low = round(payroll / b.payrollShareHigh);
  let high = round(payroll / b.payrollShareLow);
  let crossCheck: string | null = null;
  if (jobs) {
    const jl = jobs * b.revenuePerEmployeeLow;
    const jh = jobs * b.revenuePerEmployeeHigh;
    const agree = jh >= low && jl <= high;
    crossCheck = `${jobs} reported jobs × $${b.revenuePerEmployeeLow / 1000}k–$${b.revenuePerEmployeeHigh / 1000}k per employee = $${(jl / 1e6).toFixed(1)}M–$${(jh / 1e6).toFixed(1)}M (${agree ? "agrees" : "disagrees"} with payroll)`;
    if (!agree) {
      // The loan was computed from payroll documents; the job count was self-reported. Within 3×
      // neither can be preferred, so the range spans both. Beyond that the job count is not used.
      const gap = Math.sqrt(jl * jh) / Math.sqrt(low * high);
      if (gap <= 3 && gap >= 1 / 3) {
        flags.push("headcount and payroll disagree, so the range spans both methods");
        low = Math.min(low, round(jl));
        high = Math.max(high, round(jh));
      } else {
        flags.push("reported headcount is inconsistent with payroll (more than 3× apart), so it is not used");
      }
    }
  }
  const year = Number(l.DateApproved.slice(-4)) || null;
  return {
    company_id: companyId,
    method: "ppp",
    confidence: "payroll record",
    revenue_low: low,
    revenue_high: high,
    payroll,
    employees: jobs,
    basis_year: year,
    detail: {
      formula: `PPP loan $${Math.round(amount).toLocaleString("en-US")} × 12 ÷ 2.5 = payroll $${payroll.toLocaleString("en-US")}; ÷ payroll share ${b.payrollShareLow * 100}–${b.payrollShareHigh * 100}% of revenue`,
      loan: {
        number: l.LoanNumber,
        approved: l.DateApproved,
        draw: l.ProcessingMethod === "PPS" ? "second" : "first",
        amount,
        jobs_reported: jobs,
        borrower: l.BorrowerName,
        address: [l.BorrowerAddress, l.BorrowerCity, l.BorrowerZip].filter(Boolean).join(", "),
        naics: l.NAICSCode,
        business_type: l.BusinessType,
      },
      other_loans: loans.length - 1,
      flags,
      cross_check: crossCheck,
      benchmark: { source: b.source, source_url: b.source_url },
      caution: "Describes payroll in 2019–20. Not a current figure.",
    },
  };
}

/** The public-record signals the model uses. */
export interface SizeSignals {
  id: string;
  licenses: number;
  class_a: boolean;
  holders: number;
  formed_on: string | null;
  entity_type: string | null;
  has_website: boolean;
  sole_proprietor: boolean;
}

export const FEATURE_NAMES = ["intercept", "log licenses", "class A license", "log license holders", "registry date known", "age (decades, at 2020)", "LLC", "corporation", "other registered entity", "website found"];

export function features(s: SizeSignals): number[] {
  const age = s.formed_on ? Math.max(0, 2020 - Number(s.formed_on.slice(0, 4))) / 10 : 0;
  const et = s.entity_type;
  // Texas files codes, Washington words.
  const llc = et === "CL" || et === "Limited Liability Company";
  const corp = et === "CT" || et === "Corporation";
  return [
    1,
    Math.log(Math.max(1, s.licenses)),
    s.class_a ? 1 : 0,
    Math.log(Math.max(1, s.holders)),
    s.formed_on ? 1 : 0,
    age,
    llc ? 1 : 0,
    corp ? 1 : 0,
    et && !llc && !corp ? 1 : 0,
    s.has_website ? 1 : 0,
  ];
}

/** Ridge least squares by normal equations (10 features: tiny). */
export function fitRidge(X: number[][], y: number[], lambda = 1): number[] {
  const k = X[0].length;
  const A = Array.from({ length: k }, (_, i) => Array.from({ length: k + 1 }, (_, j) => (i === j && i > 0 ? lambda : 0)));
  for (let r = 0; r < X.length; r++) {
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) A[i][j] += X[r][i] * X[r][j];
      A[i][k] += X[r][i] * y[r];
    }
  }
  for (let c = 0; c < k; c++) {
    let p = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) continue;
    for (let r = 0; r < k; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[k] / row[i]));
}

const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);
function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
}

/** Deterministic one-in-five hold-out, so the check is repeatable. */
export function heldOut(id: string): boolean {
  return createHash("sha256").update(id).digest()[0] % 5 === 0;
}

export interface ModelFit {
  coef: number[];
  residualLow: number;
  residualHigh: number;
  nTrain: number;
  nTest: number;
  within50: number;
  baselineWithin50: number;
  coverage: number;
  passed: boolean;
}

/**
 * Fit log(payroll) on the training four-fifths, measure on the held-back fifth: the share whose
 * estimated payroll is within ±50% of the PPP payroll, against a baseline that guesses the
 * median for everyone. The range is the training residuals' 20th–80th percentile.
 */
export function fitAndCheck(rows: Array<{ signals: SizeSignals; payroll: number }>): ModelFit | null {
  const train = rows.filter((r) => !heldOut(r.signals.id));
  const test = rows.filter((r) => heldOut(r.signals.id));
  if (train.length < 30 || test.length < 10) return null;
  const X = train.map((r) => features(r.signals));
  const y = train.map((r) => Math.log(r.payroll));
  const coef = fitRidge(X, y);
  const resid = train.map((r, i) => y[i] - dot(coef, X[i]));
  const rl = quantile(resid, 0.2);
  const rh = quantile(resid, 0.8);
  const median = Math.exp(quantile(y, 0.5));
  let within = 0;
  let base = 0;
  let cover = 0;
  for (const r of test) {
    const p = dot(coef, features(r.signals));
    const est = Math.exp(p);
    if (Math.abs(est / r.payroll - 1) <= 0.5) within++;
    if (Math.abs(median / r.payroll - 1) <= 0.5) base++;
    if (r.payroll >= Math.exp(p + rl) && r.payroll <= Math.exp(p + rh)) cover++;
  }
  const within50 = within / test.length;
  return {
    coef,
    residualLow: rl,
    residualHigh: rh,
    nTrain: train.length,
    nTest: test.length,
    within50,
    baselineWithin50: base / test.length,
    coverage: cover / test.length,
    passed: within50 >= PASS_SHARE,
  };
}

export function modelEstimate(s: SizeSignals, fit: ModelFit, market: MarketId = DEFAULT_MARKET): SizeEstimate {
  const p = dot(fit.coef, features(s));
  const payLow = Math.exp(p + fit.residualLow);
  const payHigh = Math.exp(p + fit.residualHigh);
  const b = SIZE_BENCHMARKS[marketDef(market).trade];
  return {
    company_id: s.id,
    method: "model",
    confidence: fit.passed ? "model checked" : "low confidence",
    revenue_low: round(payLow / b.payrollShareHigh),
    revenue_high: round(payHigh / b.payrollShareLow),
    payroll: Math.round(Math.exp(p)),
    employees: null,
    basis_year: 2020,
    detail: {
      formula: `Payroll predicted from licenses, age, entity type and website (fitted on ${fit.nTrain} ${marketDef(market).short} firms with PPP loans); ÷ payroll share ${b.payrollShareLow * 100}–${b.payrollShareHigh * 100}% of revenue`,
      inputs: { licenses: s.licenses, class_a: s.class_a, holders: s.holders, formed_on: s.formed_on, entity_type: s.entity_type, website: s.has_website },
      check: `${Math.round(fit.within50 * 100)}% of ${fit.nTest} held-back firms within ±50% (guessing the median: ${Math.round(fit.baselineWithin50 * 100)}%)`,
      benchmark: { source: b.source, source_url: b.source_url },
      caution: fit.passed ? "Statistical estimate, not a reported figure." : "Low confidence: the model failed its held-back check. Do not rely on it.",
    },
  };
}

export interface SizeStats {
  companies: number;
  ppp: number;
  modeled: number;
  skipped_sole_proprietors: number;
  models: Partial<Record<MarketId, Omit<ModelFit, "coef">>>;
}

export async function computeSizeEstimates(db: Db, log: (l: string) => void = () => {}): Promise<SizeStats> {
  const members = await db.query<Omit<SizeSignals, "formed_on"> & { market: string; formed_on: string | null }>(
    `SELECT c.id, m.market, GREATEST(m.license_count, 1) AS licenses, m.classes ? 'A' AS class_a, jsonb_array_length(m.holders) AS holders,
            COALESCE(c.formed_on, m.licensed_since)::text AS formed_on, c.entity_type, c.primary_domain IS NOT NULL AS has_website, c.sole_proprietor
     FROM companies c JOIN market_members m ON m.company_id=c.id`,
  );
  const loans = await db.query<{ company_id: string; data: PppLoan }>(
    `SELECT cs.company_id, r.data FROM company_sources cs
     JOIN LATERAL (SELECT data FROM source_records sr WHERE sr.source=cs.source AND sr.external_id=cs.external_id ORDER BY fetched_at DESC LIMIT 1) r ON true
     WHERE cs.source=$1`,
    [PPP_SOURCE],
  );
  const loansBy = new Map<string, PppLoan[]>();
  for (const r of loans.rows) loansBy.set(r.company_id, [...(loansBy.get(r.company_id) ?? []), r.data]);

  // A firm in two markets gets one estimate, from its own loan when it has one.
  const estimates = new Map<string, SizeEstimate>();
  const byMarket = MARKET_IDS.map((market) => ({ market, rows: members.rows.filter((m) => m.market === market) })).filter((m) => m.rows.length);
  for (const { market, rows } of byMarket)
    for (const s of rows) {
      const e = estimates.has(s.id) ? null : pppEstimate(s.id, loansBy.get(s.id) ?? [], marketDef(market).trade);
      if (e) estimates.set(s.id, e);
    }
  const models: SizeStats["models"] = {};
  const sole = new Set<string>();
  for (const { market, rows } of byMarket) {
    const training = rows.flatMap((s) => {
      const e = estimates.get(s.id);
      if (e?.method !== "ppp" || !e.payroll || s.sole_proprietor || (e.detail.flags as string[]).some((f) => f.includes("at least"))) return [];
      return [{ signals: s, payroll: e.payroll }];
    });
    const fit = fitAndCheck(training);
    if (!fit) {
      log(`size model for ${market}: not enough firms with PPP loans to fit (${training.length})`);
      continue;
    }
    log(
      `size model for ${market}: ${Math.round(fit.within50 * 100)}% of ${fit.nTest} held-back firms within ±50% (median guess ${Math.round(fit.baselineWithin50 * 100)}%), range covers ${Math.round(fit.coverage * 100)}%`,
    );
    if (fit.passed)
      for (const s of rows) {
        if (estimates.has(s.id)) continue;
        if (s.sole_proprietor) sole.add(s.id);
        else estimates.set(s.id, modelEstimate(s, fit, market));
      }
    const { coef, ...rest } = fit;
    models[market] = rest;
    await db.query(
      `INSERT INTO size_models (id, market, n_train, n_test, within_50, baseline_within_50, range_coverage, passed, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [newId("sm_"), market, fit.nTrain, fit.nTest, fit.within50, fit.baselineWithin50, fit.coverage, fit.passed, JSON.stringify({ ...rest, coefficients: Object.fromEntries(FEATURE_NAMES.map((n, i) => [n, coef[i]])) })],
    );
  }

  const all = [...estimates.values()];
  await insertMany(
    db,
    "size_estimates",
    {
      company_id: "text", method: "text", confidence: "text", revenue_low: "float8", revenue_high: "float8",
      payroll: "float8", employees: "int", basis_year: "int", detail: "jsonb",
    },
    all.map((e) => ({ ...e })),
    `ON CONFLICT (company_id) DO UPDATE SET method=EXCLUDED.method, confidence=EXCLUDED.confidence, revenue_low=EXCLUDED.revenue_low, revenue_high=EXCLUDED.revenue_high,
       payroll=EXCLUDED.payroll, employees=EXCLUDED.employees, basis_year=EXCLUDED.basis_year, detail=EXCLUDED.detail, computed_at=now()`,
  );
  await db.query(
    `DELETE FROM size_estimates e WHERE EXISTS (SELECT 1 FROM market_members m WHERE m.company_id = e.company_id)
       AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS k(id) WHERE k.id = e.company_id)`,
    [all.map((e) => e.company_id)],
  );
  await db.exec("ANALYZE size_estimates");
  const stats: SizeStats = {
    companies: new Set(members.rows.map((m) => m.id)).size,
    ppp: all.filter((e) => e.method === "ppp").length,
    modeled: all.filter((e) => e.method === "model").length,
    skipped_sole_proprietors: sole.size,
    models,
  };
  log(`size estimates done: ${JSON.stringify({ ...stats, models: undefined })}`);
  return stats;
}

interface EstimateRow {
  company_id: string;
  method: SizeMethod;
  confidence: SizeConfidence;
  revenue_low: number;
  revenue_high: number;
  basis_year: number | null;
}

/**
 * Find the market estimate for a company found by a run: the same record, the same website, or
 * a distinctive name held by exactly one market company. Low-confidence estimates are ignored.
 */
export async function findMarketEstimate(
  db: Db,
  c: { company_id: string; display_name: string; primary_domain: string | null },
): Promise<{ row: EstimateRow; basis: string } | null> {
  const cols = "e.company_id, e.method, e.confidence, e.revenue_low, e.revenue_high, e.basis_year";
  const usable = "e.confidence <> 'low confidence'";
  const own = await db.query<EstimateRow>(`SELECT ${cols} FROM size_estimates e WHERE e.company_id=$1 AND ${usable}`, [c.company_id]);
  if (own.rows[0]) return { row: own.rows[0], basis: "market record" };
  if (c.primary_domain) {
    const byDomain = await db.query<EstimateRow & { display_name: string }>(
      `SELECT ${cols}, co.display_name FROM size_estimates e JOIN companies co ON co.id=e.company_id
       WHERE co.primary_domain=$1 AND co.market_key IS NOT NULL AND ${usable} LIMIT 2`,
      [c.primary_domain],
    );
    if (byDomain.rows.length === 1) return { row: byDomain.rows[0], basis: `same website as license record ${byDomain.rows[0].display_name}` };
  }
  const n = normalizeName(c.display_name);
  if (!distinctiveName(n)) return null;
  const byName = await db.query<EstimateRow & { display_name: string; county: string | null }>(
    `SELECT ${cols}, co.display_name, co.county FROM companies co LEFT JOIN size_estimates e ON e.company_id=co.id
     WHERE co.name_norm=$1 AND co.market_key IS NOT NULL LIMIT 2`,
    [n],
  );
  const only = byName.rows.length === 1 ? byName.rows[0] : null;
  if (!only?.method || only.confidence === "low confidence") return null;
  return { row: only, basis: `same distinctive name as license record ${only.display_name}${only.county ? ` (${only.county} County)` : ""}` };
}

/** Express a market estimate in the thesis metric. EBITDA needs a sourced margin benchmark. */
export function estimateInMetric(
  found: { row: EstimateRow; basis: string },
  metric: EstimatedSize["metric"],
  benchmark: MarginBenchmark | null,
): EstimatedSize | null {
  const { row } = found;
  const source = row.method === "ppp" ? `PPP loan payroll (${row.basis_year ?? "2020–21"} loan) ÷ industry payroll share` : "model from license and registry signals";
  if (metric === "revenue") {
    return { metric, low: row.revenue_low, high: row.revenue_high, currency: "USD", method: source, basis: found.basis };
  }
  if (metric === "ebitda" && benchmark?.source_url && benchmark.margin_low > 0 && benchmark.margin_high < 1) {
    return {
      metric,
      low: Math.round(row.revenue_low * benchmark.margin_low),
      high: Math.round(row.revenue_high * benchmark.margin_high),
      currency: "USD",
      method: `${source} × EBITDA margin ${(benchmark.margin_low * 100).toFixed(0)}–${(benchmark.margin_high * 100).toFixed(0)}%`,
      basis: found.basis,
    };
  }
  return null;
}
