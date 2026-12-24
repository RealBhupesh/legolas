"use client";
import { formatRange } from "@/lib/money";
import type { CompanyFact, FinancialFact } from "@/lib/types";
import { cap, fmtDate, SourceBadge, SourceLink, StoredText, VerifyBadge } from "./ui";

/** The stored page a fact came from, as both the run and company views return it. */
export interface PageRef {
  id: string;
  url: string;
  text_status: string;
  retrieved_at: string;
  text_chars: number;
}

export const METRIC_LABEL: Record<string, string> = { revenue: "Revenue", ebitda: "EBITDA", sde: "SDE", net_income: "Net income" };
const PERIOD_LABEL: Record<string, string> = { annual: "annual", ttm: "TTM", run_rate: "run-rate", quarterly: "quarterly", unspecified: "period not stated" };
const FIELD_LABEL: Record<string, string> = {
  description: "Description",
  service: "Service",
  hq_address: "HQ address",
  operating_location: "Operating location",
  phone: "Phone",
  ownership: "Ownership",
};

export function figureText(f: FinancialFact) {
  const period = f.fiscal_year ?? PERIOD_LABEL[f.period_type];
  return {
    amount: formatRange(f.value_low, f.value_high, f.currency === "unknown" ? "USD" : f.currency),
    label: `${METRIC_LABEL[f.metric]}${f.adjusted ? " (adj.)" : ""}, ${period}${f.fiscal_year && f.period_type !== "annual" ? ` ${PERIOD_LABEL[f.period_type]}` : ""}`,
  };
}

export function FinancialList({ items, pages }: { items: FinancialFact[]; pages: Map<string, PageRef> }) {
  if (items.length === 0) return <p className="muted text-[13px]">No revenue, EBITDA, SDE or net income figure was found on the pages read.</p>;
  return (
    <ul className="divide-y divide-[var(--rule)]">
      {items.map((f) => {
        const p = f.page_id ? pages.get(f.page_id) : undefined;
        const t = figureText(f);
        const warnings = [f.stale && "Stale", f.undated && "Undated", f.conflict && "Conflicts with another figure", f.currency === "unknown" && "Currency not stated"].filter(Boolean);
        return (
          <li key={f.id} className="py-3 text-[13px] first:pt-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-base font-semibold">{t.amount}</span>
              <span>{t.label}</span>
              <SourceBadge type={f.source_type} fromModel={f.source_type_from_model} />
              <VerifyBadge status={f.verification_status} reason={f.verification_reason} />
              {warnings.map((w) => (
                <span key={w as string} className="badge badge-warn">
                  {w}
                </span>
              ))}
            </div>
            {f.derivation ? (
              <div className="muted mt-1.5">
                {f.derivation.formula}. Revenue {formatRange(f.derivation.revenue_low, f.derivation.revenue_high, f.currency)} (<SourceLink href={f.derivation.revenue_source_url}>source</SourceLink>) × margin{" "}
                {(f.derivation.margin_low * 100).toFixed(1)}–{(f.derivation.margin_high * 100).toFixed(1)}% (<SourceLink href={f.derivation.benchmark_source_url}>benchmark</SourceLink>, {f.derivation.benchmark_source_date})
              </div>
            ) : (
              <>
                <blockquote className="quote mt-2">{f.quote}</blockquote>
                <div className="muted mt-1.5 text-xs">
                  Written as {f.original_text}
                  {f.entity_name_in_source ? ` for ${f.entity_name_in_source}` : ""}. Read {fmtDate(p?.retrieved_at)}
                  {f.source_date ? `, published ${fmtDate(f.source_date)}` : ""}.
                </div>
                <Links url={f.source_url} page={p} quote={f.quote} />
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FactList({ items, pages }: { items: CompanyFact[]; pages: Map<string, PageRef> }) {
  if (items.length === 0) return <p className="muted text-[13px]">No facts were extracted.</p>;
  return (
    <ul className="divide-y divide-[var(--rule)]">
      {items.map((f) => (
        <li key={f.id} className="py-3 text-[13px] first:pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="muted">{FIELD_LABEL[f.field]}</span>
            <VerifyBadge status={f.verification_status} reason={f.verification_reason} />
          </div>
          <div className="mt-0.5 font-medium">{f.field === "ownership" && f.ownership_type ? cap(f.ownership_type.replace(/_/g, " ")) : f.value}</div>
          <blockquote className="quote mt-2">{f.quote}</blockquote>
          <Links url={pages.get(f.page_id)?.url ?? null} page={pages.get(f.page_id)} quote={f.quote} />
        </li>
      ))}
    </ul>
  );
}

function Links({ url, page, quote }: { url: string | null; page?: PageRef; quote: string }) {
  return (
    <div className="mt-1.5 flex flex-wrap items-start gap-x-4 gap-y-1 text-xs">
      <SourceLink href={url} />
      {page?.text_status === "ok" && <StoredText pageId={page.id} quote={quote} />}
    </div>
  );
}

export function PageList({ pages }: { pages: PageRef[] }) {
  return (
    <ul className="space-y-1.5 text-[13px]">
      {pages.map((p) => (
        <li key={p.id} className="flex flex-wrap items-baseline gap-x-3">
          <SourceLink href={p.url} />
          <span className="muted text-xs">
            {p.text_status === "ok" ? `${p.text_chars.toLocaleString()} characters` : cap(p.text_status.replace(/_/g, " "))}, {fmtDate(p.retrieved_at)}
          </span>
        </li>
      ))}
    </ul>
  );
}
