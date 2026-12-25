"use client";
import { useEffect, useId, useRef, useState } from "react";
import { STAGE_LABEL, STAGES, type Stage } from "@/lib/pipeline-stages";
export { titleCase } from "@/lib/events";
import type { ResultGroup, ScorePart, SourceType, VerificationStatus } from "@/lib/types";
import { invalidate, patchCache, send } from "./api-client";
import { Icon, type IconName } from "./icons";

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
  if (status === "source_states")
    return (
      <span className="badge badge-ok">
        <Icon name="check" size={11} />
        Source states
      </span>
    );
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

/** Score with one segment per part: width is the part's weight, fill is the points earned. */
export function ScoreBar({ parts, total }: { parts: ScorePart[]; total: number }) {
  return (
    <div className="flex items-center gap-2.5" role="img" aria-label={`Score ${total} of 100. ${parts.map((p) => `${p.key} ${p.points} of ${p.max}`).join(", ")}`}>
      <span className="w-5 text-right font-semibold">{total}</span>
      <div className="flex h-1.5 w-28 gap-[2px]">
        {parts.map((p) => (
          <div key={p.key} className="h-full overflow-hidden rounded-full" style={{ width: `${p.max}%`, background: "var(--off-bg)" }} title={`${cap(p.key)}: ${p.points} of ${p.max}`}>
            <div className="h-full rounded-full" style={{ width: `${(p.points / p.max) * 100}%`, background: "var(--accent)" }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Every score part with its bar and the reason behind it. */
export function ScoreBreakdown({ parts }: { parts: ScorePart[] }) {
  return (
    <ul className="space-y-3">
      {parts.map((p) => (
        <li key={p.key} className="grid grid-cols-[88px_1fr] gap-x-3 text-[13px]">
          <span className="font-medium">{cap(p.key)}</span>
          <span className="flex items-center gap-2">
            <span className="h-1.5 flex-1 overflow-hidden rounded-full" style={{ background: "var(--off-bg)" }}>
              <span className="block h-full rounded-full" style={{ width: `${(p.points / p.max) * 100}%`, background: "var(--accent)" }} />
            </span>
            <span className="muted w-12 text-right">
              {p.points} / {p.max}
            </span>
          </span>
          <span className="muted col-start-2 text-xs">
            {cap(p.reason.replace(/^\w+ \d+ of \d+: /, ""))} {p.link && <SourceLink href={p.link}>Source</SourceLink>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export const GROUP_SHORT: Record<ResultGroup, string> = { confirmed: "Confirmed", possible: "Possible", needs_checking: "Needs checking", outside: "Outside" };
const GROUP_BADGE: Record<ResultGroup, string> = { confirmed: "badge-ok", possible: "badge-warn", needs_checking: "badge-off", outside: "badge-off" };
export function GroupBadge({ group }: { group: ResultGroup }) {
  return (
    <span className={`badge ${GROUP_BADGE[group]}`}>
      {group === "confirmed" && <Icon name="check" size={11} />}
      {GROUP_SHORT[group]}
    </span>
  );
}

export interface SaleSignals {
  score: number;
  tier: "strong" | "some" | null;
  signals: Array<{ key: string; points: number; text: string }>;
  caution: string | null;
}
/** How many public-record signs suggest an owner may be open to a sale. Hover for the reasons. */
export function SignalBadge({ tier, caution, reasons }: { tier: SaleSignals["tier"]; caution: string | null; reasons?: string[] }) {
  if (caution) return <span className="badge badge-warn" title={caution}>Caution</span>;
  if (!tier) return null;
  return (
    <span className={`badge ${tier === "strong" ? "badge-ok" : "badge-off"}`} title={reasons?.join("\n")}>
      {tier === "strong" ? "Strong" : "Some"}
    </span>
  );
}

export function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
export function money(v: number): string {
  return v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : `$${Math.round(v / 1e3)}k`;
}

export function PageHeader({ title, sub, back, children }: { title: React.ReactNode; sub?: React.ReactNode; back?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="mb-6">
      {back && <div className="mb-2 text-[13px]">{back}</div>}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-3xl flex-1 basis-80">
          <h1 className="break-words">{title}</h1>
          {sub && <div className="muted mt-1">{sub}</div>}
        </div>
        {children && <div className="flex flex-wrap items-center gap-2 print:hidden">{children}</div>}
      </div>
    </header>
  );
}

export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: Array<{ key: K; label: string; count?: number }>; value: K; onChange: (k: K) => void }) {
  return (
    <div className="rule mb-4 flex gap-6 overflow-x-auto border-b" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} className="tab whitespace-nowrap" onClick={() => onChange(t.key)}>
          {t.label}
          {t.count !== undefined && <span className="muted ml-1.5 font-normal">{t.count.toLocaleString()}</span>}
        </button>
      ))}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-lg" style={{ background: "var(--off-bg)", color: "var(--muted)" }}>
        <Icon name={icon} size={18} />
      </div>
      <p className="font-medium">{title}</p>
      {children && <div className="muted mt-1 text-[13px]">{children}</div>}
    </div>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="rounded-lg px-3 py-2 text-[13px]" style={{ color: "var(--bad)", background: "var(--bad-bg)" }}>
      {children}
    </p>
  );
}

export function Skeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" className="space-y-4 py-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex gap-6">
          <div className="skeleton h-4 flex-[3]" />
          <div className="skeleton h-4 flex-[2]" />
          <div className="skeleton h-4 flex-1" />
        </div>
      ))}
    </div>
  );
}

/** A button that opens a small panel. Closes on Escape, an outside click, or when `children` calls close. */
export function Popover({ trigger, className = "btn", on, align = "left", children }: { trigger: React.ReactNode; className?: string; on?: boolean; align?: "left" | "right"; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button ref={button} type="button" className={className} data-on={on} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <div id={id} className={`pop absolute top-full z-30 mt-1.5 w-max max-w-[min(340px,calc(100vw-32px))] p-3 text-[13px] ${align === "right" ? "right-0" : "left-0"}`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** Add to or remove from the pipeline. The screen updates before the server answers. */
export async function toggleSaved(companyId: string, saved: boolean) {
  if (saved) await send("DELETE", `/api/shortlist?company_id=${encodeURIComponent(companyId)}`);
  else await send("POST", "/api/shortlist", { company_id: companyId });
  invalidate("/api/shortlist", "/api/companies/", "/api/runs/", "/api/market", "/api/lists/");
}

export function SaveButton({ companyId, name, saved: actual, onError }: { companyId: string; name: string; saved: boolean; onError?: (m: string) => void }) {
  const [pending, setPending] = useState<boolean | null>(null);
  useEffect(() => setPending(null), [actual]);
  const saved = pending ?? actual;
  return (
    <button
      type="button"
      className="icon-btn"
      style={saved ? { color: "var(--accent)" } : undefined}
      aria-pressed={saved}
      aria-label={saved ? `Remove ${name} from the pipeline` : `Add ${name} to the pipeline`}
      title={saved ? "In the pipeline" : "Add to the pipeline"}
      onClick={(e) => {
        e.stopPropagation();
        setPending(!saved);
        toggleSaved(companyId, saved).catch((err: Error) => {
          setPending(null);
          onError?.(err.message);
        });
      }}
    >
      <Icon name="star" fill={saved} />
    </button>
  );
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
}
export interface PipelineItem {
  company_id: string;
  added_at: string;
  stage: Stage;
  stage_at: string;
  /** What to do next, and the day it is due (YYYY-MM-DD). */
  next_step: string | null;
  due_on: string | null;
  owner_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  display_name: string;
  primary_domain: string | null;
  hq_city: string | null;
  hq_state: string | null;
  county: string | null;
  revenue_low: number | null;
  revenue_high: number | null;
  signal_tier: SaleSignals["tier"];
  signal_caution: string | null;
  notes: number;
  run_id: string | null;
  result_group: ResultGroup | null;
  score: number | null;
  group_reason: string | null;
  thesis_text: string | null;
}

export type PipelineChange = Partial<Pick<PipelineItem, "stage" | "owner_id" | "next_step" | "due_on">>;

/** "Overdue", "Due today" or "Due 4 Jan", for a day written YYYY-MM-DD, by the reader's own calendar. */
export function dueLabel(day: string): { text: string; late: boolean } {
  const today = new Date().toLocaleDateString("en-CA");
  const text = new Date(`${day}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
  return day < today ? { text: `Overdue since ${text}`, late: true } : { text: day === today ? "Due today" : `Due ${text}`, late: day === today };
}

/** Change a company's place in the pipeline, showing the change at once. */
export async function updatePipeline(companyId: string, change: PipelineChange) {
  patchCache<{ items: PipelineItem[]; team: TeamMember[] }>("/api/shortlist", (d) => {
    const owner = d.team.find((t) => t.id === change.owner_id);
    const names = change.owner_id === undefined ? {} : { owner_name: owner?.name ?? null, owner_email: owner?.email ?? null };
    return { ...d, items: d.items.map((i) => (i.company_id === companyId ? { ...i, ...change, ...names } : i)) };
  });
  try {
    await send("PATCH", "/api/shortlist", { company_id: companyId, ...change });
  } finally {
    invalidate("/api/shortlist", `/api/companies/${companyId}`);
  }
}

export function StageSelect({ value, onChange, label, className = "input" }: { value: Stage; onChange: (s: Stage) => void; label: string; className?: string }) {
  return (
    <select className={className} aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Stage)}>
      {STAGES.map((s) => (
        <option key={s} value={s}>
          {STAGE_LABEL[s]}
        </option>
      ))}
    </select>
  );
}

export function OwnerSelect({ value, team, onChange, label, className = "input max-w-full" }: { className?: string; value: string | null; team: TeamMember[]; onChange: (id: string | null) => void; label: string }) {
  return (
    <select className={className} aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">No owner</option>
      {team.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name || t.email}
        </option>
      ))}
    </select>
  );
}

/** Outbound link to a web source. */
export function SourceLink({ href, children }: { href: string | null; children?: React.ReactNode }) {
  if (!href) return null;
  let label = href;
  try {
    const u = new URL(href);
    if (u.protocol !== "http:" && u.protocol !== "https:") return <span>{href}</span>;
    label = u.hostname + (u.pathname.length > 1 ? u.pathname : "");
  } catch {
    return <span>{href}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="[overflow-wrap:anywhere]">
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

/** (509) 555-0100 for a ten-digit US number; anything else as it was filed. */
export function fmtPhone(s: string): string {
  const m = /^1?(\d{3})(\d{3})(\d{4})$/.exec(s.replace(/[\s().+-]/g, ""));
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : s;
}

/** 24 Dec 2026. */
export function fmtDate(s: string | null | undefined): string {
  if (!s) return "—";
  const d = new Date(s);
  // A date with no time is a calendar date: show it as written, whatever the viewer's time zone.
  const timeZone = /^\d{4}-\d{2}-\d{2}$/.test(s) ? "UTC" : undefined;
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone });
}

export function ago(s: string | null | undefined): string {
  if (!s) return "never";
  const sec = Math.max(0, (Date.now() - new Date(s).getTime()) / 1000);
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 7 * 86400) return `${Math.floor(sec / 86400)}d ago`;
  return fmtDate(s);
}
