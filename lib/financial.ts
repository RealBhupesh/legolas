import { CONFLICT_RATIO, STALE_YEARS } from "./config";
import type { Criteria, FinancialFact, MarginBenchmark } from "./types";

/**
 * The one figure a results list shows: the thesis metric first, and only if its source states it or we
 * calculated it from one that does. A list has no room for "the page doesn't say this".
 */
export function headlineFigure(facts: FinancialFact[], c: Pick<Criteria, "size_metric">): FinancialFact | null {
  const rank = (f: FinancialFact) => (f.metric === c.size_metric ? 0 : 10) + (f.source_type === "our_calculation" ? 1 : 0);
  return facts.filter((f) => f.verification_status === "source_states" || f.source_type === "our_calculation").sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** The reporting year. Publication dates are provenance, not reporting periods. */
export function factYear(f: Pick<FinancialFact, "fiscal_year" | "as_of_date" | "source_date">): number | null {
  if (f.fiscal_year) return f.fiscal_year;
  const y = Number(f.as_of_date?.slice(0, 4));
  return Number.isFinite(y) && y > 1900 ? y : null;
}

/** Stale: the supported fiscal year or period end is more than 3 years before today. */
export function staleFlags(
  f: Pick<FinancialFact, "fiscal_year" | "as_of_date" | "source_date">,
  today: Date,
): { stale: boolean; undated: boolean } {
  const cutoff = new Date(today);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - STALE_YEARS);
  if (f.fiscal_year) {
    // A fiscal year is treated as ending on 31 December of that year.
    return { stale: new Date(Date.UTC(f.fiscal_year, 11, 31)) < cutoff, undated: false };
  }
  const d = f.as_of_date;
  if (d) {
    const parsed = new Date(d.length === 4 ? `${d}-12-31` : d);
    if (!Number.isNaN(parsed.getTime())) return { stale: parsed < cutoff, undated: false };
  }
  return { stale: false, undated: true };
}

function mid(f: FinancialFact): number {
  return (f.value_low + f.value_high) / 2;
}

function periodsOverlap(a: FinancialFact, b: FinancialFact): boolean {
  const ya = factYear(a);
  const yb = factYear(b);
  // Without a year on either side we cannot tell the periods apart, so treat them as overlapping.
  if (ya === null || yb === null) return true;
  return Math.abs(ya - yb) <= (a.period_type === "ttm" || b.period_type === "ttm" ? 1 : 0);
}

/**
 * Conflict: two source_states facts with the same metric and overlapping periods differ by
 * more than 25%. Returns the ids of every fact in a conflicting pair.
 */
export function conflictingIds(facts: FinancialFact[]): Set<string> {
  const out = new Set<string>();
  const eligible = facts.filter(
    (f) => f.verification_status === "source_states" && f.source_type !== "our_calculation",
  );
  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const a = eligible[i];
      const b = eligible[j];
      if (a.metric !== b.metric || a.currency !== b.currency) continue;
      if (!periodsOverlap(a, b)) continue;
      const lo = Math.min(mid(a), mid(b));
      const hi = Math.max(mid(a), mid(b));
      if (lo <= 0) continue;
      if ((hi - lo) / lo > CONFLICT_RATIO) {
        out.add(a.id);
        out.add(b.id);
      }
    }
  }
  return out;
}

/** Recompute stale, undated and conflict on a company's facts. */
export function applyFinancialFlags(facts: FinancialFact[], today: Date): FinancialFact[] {
  const conflicts = conflictingIds(facts);
  return facts.map((f) => {
    if (f.source_type === "our_calculation") return f;
    const { stale, undated } = staleFlags(f, today);
    return { ...f, stale, undated, conflict: conflicts.has(f.id) };
  });
}

/**
 * Revenue -> EBITDA estimate. Only when the thesis metric is EBITDA, the company has a
 * source_states revenue fact that is annual or TTM and not stale/undated, and a margin
 * benchmark row with a source exists for the industry. Otherwise null: size stays unknown.
 */
export function estimateEbitda(
  facts: FinancialFact[],
  criteria: Criteria,
  benchmark: MarginBenchmark | null,
  newId: () => string,
): FinancialFact | null {
  if (criteria.size_metric !== "ebitda") return null;
  if (!benchmark || !benchmark.source_url || !benchmark.source_date) return null;
  if (!(benchmark.margin_low > 0 && benchmark.margin_high >= benchmark.margin_low && benchmark.margin_high < 1)) return null;
  const revenue = facts
    .filter(
      (f) =>
        f.metric === "revenue" &&
        f.verification_status === "source_states" &&
        f.source_type !== "our_calculation" &&
        (f.period_type === "annual" || f.period_type === "ttm") &&
        !f.stale &&
        !f.undated &&
        f.currency === criteria.currency,
    )
    .sort((a, b) => (factYear(b) ?? 0) - (factYear(a) ?? 0))[0];
  if (!revenue) return null;
  const low = Math.round(revenue.value_low * benchmark.margin_low);
  const high = Math.round(revenue.value_high * benchmark.margin_high);
  return {
    id: newId(),
    company_id: revenue.company_id,
    entity_name_in_source: revenue.entity_name_in_source,
    metric: "ebitda",
    adjusted: false,
    value_low: low,
    value_high: high,
    currency: revenue.currency,
    original_text: `revenue ${revenue.original_text} × margin ${(benchmark.margin_low * 100).toFixed(1)}–${(benchmark.margin_high * 100).toFixed(1)}%`,
    period_type: revenue.period_type,
    fiscal_year: revenue.fiscal_year,
    as_of_date: revenue.as_of_date,
    source_date: revenue.source_date,
    source_type: "our_calculation",
    source_type_suggested: null,
    source_type_from_model: false,
    page_id: null,
    source_url: null,
    quote: "",
    verification_status: "source_states",
    verification_reason: null,
    stale: false,
    undated: false,
    conflict: false,
    derivation: {
      formula: "EBITDA estimate = revenue × industry EBITDA margin range",
      revenue_fact_id: revenue.id,
      revenue_low: revenue.value_low,
      revenue_high: revenue.value_high,
      revenue_source_url: revenue.source_url,
      margin_low: benchmark.margin_low,
      margin_high: benchmark.margin_high,
      benchmark_source_url: benchmark.source_url,
      benchmark_source_date: benchmark.source_date,
    },
  };
}
