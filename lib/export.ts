import { toCsv } from "./csv";
import { formatRange } from "./money";
import type { FinancialFact, ScorePart } from "./types";

type Row = Record<string, unknown>;

const HEADER = [
  "group", "score", "company", "domain", "website", "hq_city", "hq_state",
  "size_points", "industry_points", "location_points", "evidence_points", "ownership_points",
  "top_reason", "top_missing", "flags",
  "metric", "value", "currency", "period", "fiscal_year", "source_type", "verification_status", "verification_reason",
  "quote", "source_url", "retrieved_at",
];

/** One row per financial fact (or one row per company with none), with source URLs and statuses. */
export function runCsv(companies: Row[], financial: FinancialFact[], pages: Row[]): string {
  const retrieved = new Map(pages.map((p) => [p.id as string, p.retrieved_at]));
  const rows: unknown[][] = [];
  for (const c of companies) {
    if (c.status !== "done") continue;
    const parts = (c.score_parts as ScorePart[] | null) ?? [];
    const pts = (k: string) => parts.find((p) => p.key === k)?.points ?? "";
    const missing = (c.missing as Array<{ text: string }> | null) ?? [];
    const base = [
      c.result_group, c.score, c.display_name, c.primary_domain, c.website_url, c.hq_city, c.hq_state,
      pts("size"), pts("industry"), pts("location"), pts("evidence"), pts("ownership"),
      parts[0]?.reason ?? "", missing[0]?.text ?? "", ((c.flags as string[]) ?? []).join("; "),
    ];
    const fin = financial.filter((f) => f.company_id === c.company_id);
    if (!fin.length) {
      rows.push([...base, "", "", "", "", "", "", "", "", "", "", ""]);
      continue;
    }
    for (const f of fin) {
      rows.push([
        ...base,
        f.metric + (f.adjusted ? " (adjusted)" : ""),
        formatRange(f.value_low, f.value_high, f.currency),
        f.currency, f.period_type, f.fiscal_year ?? "", f.source_type, f.verification_status, f.verification_reason ?? "",
        f.quote, f.source_url ?? f.derivation?.revenue_source_url ?? "", f.page_id ? retrieved.get(f.page_id) ?? "" : "",
      ]);
    }
  }
  return toCsv(HEADER, rows);
}
