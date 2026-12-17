"use client";
import { useState } from "react";
import type { ScorePart, SourceType, VerificationStatus } from "@/lib/types";

export const SOURCE_LABEL: Record<SourceType, string> = {
  company_reported: "Company-reported",
  news_report: "News report",
  third_party_estimate: "Third-party estimate",
  broker_listing: "Broker listing",
  our_calculation: "Our calculation",
  unknown: "Unknown source",
};

export const REASON_LABEL: Record<string, string> = {
  no_page: "cited page was never fetched",
  unsupported_format: "PDF or other format we can't read",
  quote_not_found: "quote is not on the page",
  value_mismatch: "number in the quote doesn't match",
  partial_money_quote: "quote cuts off part of the amount or range",
  metric_mismatch: "quote names a different metric",
  ambiguous_metric: "quote does not tie this figure to a single metric",
  entity_mismatch: "quote is about another company",
};

export function VerifyBadge({ status, reason }: { status: VerificationStatus; reason?: string | null }) {
  if (status === "source_states") return <span className="badge badge-ok">Source states</span>;
  if (status === "unsupported_format") return <span className="badge badge-off" title={REASON_LABEL.unsupported_format}>Can't read format</span>;
  if (status === "unknown") return <span className="badge badge-off">Unknown</span>;
  return (
    <span className="badge badge-warn" title={reason ? REASON_LABEL[reason] ?? reason : undefined}>
      Unverified{reason ? `: ${REASON_LABEL[reason] ?? reason}` : ""}
    </span>
  );
}

export function SourceBadge({ type, fromModel }: { type: SourceType; fromModel?: boolean }) {
  const cls = type === "company_reported" || type === "news_report" ? "badge-ok" : type === "our_calculation" ? "badge-warn" : "badge-off";
  return (
    <span className={`badge ${cls}`} title={fromModel ? "Source type suggested by the model; code had no rule for this page" : undefined}>
      {SOURCE_LABEL[type]}
      {fromModel ? " (model-typed)" : ""}
    </span>
  );
}

const SEG_COLOR: Record<ScorePart["key"], string> = {
  size: "var(--s-size)",
  industry: "var(--s-industry)",
  location: "var(--s-location)",
  evidence: "var(--s-evidence)",
  ownership: "var(--s-ownership)",
};

/** Five-part score bar: each segment's width is its max weight, its fill is the points earned. */
export function ScoreBar({ parts, total }: { parts: ScorePart[]; total: number }) {
  return (
    <div className="flex items-center gap-2" aria-label={`Score ${total} of 100`}>
      <span className="w-7 text-right font-semibold">{total}</span>
      <div className="flex h-3 w-40 gap-[2px]">
        {parts.map((p) => (
          <div
            key={p.key}
            className="relative h-full overflow-hidden rounded-[2px]"
            style={{ width: `${p.max}%`, background: "var(--off-bg)" }}
            title={p.reason}
          >
            <div className="h-full" style={{ width: `${(p.points / p.max) * 100}%`, background: SEG_COLOR[p.key] }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ScoreLegend() {
  return (
    <div className="muted flex flex-wrap gap-3 text-xs">
      {(["size", "industry", "location", "evidence", "ownership"] as const).map((k) => (
        <span key={k} className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-3 rounded-sm" style={{ background: SEG_COLOR[k] }} />
          {k === "size" ? "Size 35" : k === "industry" ? "Industry 25" : k === "location" ? "Location 15" : k === "evidence" ? "Evidence 15" : "Ownership 10"}
        </span>
      ))}
    </div>
  );
}

/** Outbound source link; demo evidence can only be read locally. */
export function SourceLink({ href, children }: { href: string | null; children?: React.ReactNode }) {
  if (!href) return null;
  if (process.env.NEXT_PUBLIC_LEGOLAS_FIXTURE_DEMO === "1") {
    return <span className="break-all" title={href}>Synthetic source</span>;
  }
  let label = href;
  try {
    const u = new URL(href);
    if (u.protocol !== "http:" && u.protocol !== "https:") return <span>{href}</span>;
    label = u.hostname + (u.pathname.length > 1 ? u.pathname : "");
  } catch {
    return <span>{href}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all">
      {children ?? label}
    </a>
  );
}

/** Stored page text with the quote highlighted. Rendered as text nodes only, never HTML. */
export function StoredText({ pageId, quote }: { pageId: string; quote: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function toggle() {
    if (!open && text === null) {
      const r = await fetch(`/api/pages/${encodeURIComponent(pageId)}`);
      if (r.ok) setText(((await r.json()) as { text: string }).text);
      else setErr("Could not load the stored page text.");
    }
    setOpen(!open);
  }
  let body: React.ReactNode = text;
  if (text && quote) {
    const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
    const i = norm(text).indexOf(norm(quote).trim());
    if (i >= 0) {
      const from = Math.max(0, i - 600);
      const to = Math.min(text.length, i + quote.length + 600);
      body = (
        <>
          {from > 0 ? "…" : ""}
          {text.slice(from, i)}
          <mark>{text.slice(i, i + quote.trim().length)}</mark>
          {text.slice(i + quote.trim().length, to)}
          {to < text.length ? "…" : ""}
        </>
      );
    }
  }
  return (
    <div>
      <button className="text-xs underline" style={{ color: "var(--accent)" }} onClick={toggle}>
        {open ? "Hide stored text" : "Show stored text"}
      </button>
      {open && (
        <pre className="quote mt-1 max-h-64 overflow-auto text-xs" style={{ fontFamily: "inherit" }}>
          {err ?? body ?? "Loading…"}
        </pre>
      )}
    </div>
  );
}

export function fmtDate(s: string | null | undefined): string {
  if (!s) return "—";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString().slice(0, 10);
}
