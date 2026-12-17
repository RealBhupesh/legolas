"use client";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { formatRange } from "@/lib/money";
import { GROUP_LABEL, GROUP_ORDER } from "@/lib/score";
import type { CompanyFact, Criteria, FinancialFact, MissingItem, ResultGroup, ScorePart } from "@/lib/types";
import { fmtDate, ScoreBar, ScoreLegend, SourceBadge, SourceLink, StoredText, VerifyBadge } from "../../ui";

interface CompanyRow {
  company_id: string;
  position: number;
  status: "pending" | "done" | "failed" | "skipped";
  error: string | null;
  candidate: { name: string; website_url: string; reason: string; lead_url: string; confirmed: boolean; city: string; state: string };
  result_group: ResultGroup | null;
  score: number | null;
  score_parts: ScorePart[] | null;
  missing: MissingItem[] | null;
  flags: string[];
  group_reason: string | null;
  display_name: string;
  primary_domain: string | null;
  website_url: string | null;
  hq_city: string | null;
  hq_state: string | null;
  saved: boolean;
}
interface PageRow {
  id: string;
  company_id: string | null;
  url: string;
  registrable_domain: string | null;
  content_type: string;
  text_status: string;
  retrieved_at: string;
  source_date: string | null;
  text_chars: number;
}
interface RunViewData {
  run: { id: string; thesis_text: string; criteria: Criteria; status: string; stop_reason: string | null; log: Array<{ at: string; line: string }>; created_at: string; cursor?: { market?: { summary: string } } };
  companies: CompanyRow[];
  pages: PageRow[];
  facts: CompanyFact[];
  financial: FinancialFact[];
  cost: { total_usd: number; search_usd: number; token_usd: number; searches: number; fetches: number; input_tokens: number; output_tokens: number; calls: number };
  limits: { runCompanies: number };
  job: { status: "queued" | "running" | "done" | "failed" | "cancelled"; kind: string; attempts: number; last_error: string | null; updated_at: string } | null;
}

const METRIC_LABEL: Record<string, string> = { revenue: "Revenue", ebitda: "EBITDA", sde: "SDE", net_income: "Net income" };
const PERIOD_LABEL: Record<string, string> = { annual: "annual", ttm: "TTM", run_rate: "run-rate", quarterly: "quarterly", unspecified: "period not stated" };
const FIELD_LABEL: Record<string, string> = {
  description: "Description",
  service: "Service",
  hq_address: "HQ address",
  operating_location: "Operating location",
  phone: "Phone",
  ownership: "Ownership",
};

function FigureLine({ f }: { f: FinancialFact }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="font-medium">{formatRange(f.value_low, f.value_high, f.currency === "unknown" ? "USD" : f.currency)}</span>
      {f.currency === "unknown" && <span className="badge badge-off">currency not stated</span>}
      <span>
        {METRIC_LABEL[f.metric]}
        {f.adjusted ? " (adj.)" : ""}, {f.fiscal_year ?? PERIOD_LABEL[f.period_type]}
        {f.fiscal_year && f.period_type !== "annual" ? ` ${PERIOD_LABEL[f.period_type]}` : ""}
      </span>
      <SourceBadge type={f.source_type} fromModel={f.source_type_from_model} />
      <VerifyBadge status={f.verification_status} reason={f.verification_reason} />
    </span>
  );
}

/** The figure shown in the Size column: the one that matters for the thesis metric. */
function headlineFigure(fin: FinancialFact[], c: Criteria): FinancialFact | null {
  const rank = (f: FinancialFact) =>
    (f.metric === c.size_metric ? 0 : 10) + (f.verification_status === "source_states" ? 0 : 5) + (f.source_type === "our_calculation" ? 1 : 0);
  return [...fin].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

function SidePanel({ row, data, onClose }: { row: CompanyRow; data: RunViewData; onClose: () => void }) {
  const pages = new Map(data.pages.map((p) => [p.id, p]));
  const facts = data.facts.filter((f) => f.company_id === row.company_id);
  const fin = data.financial.filter((f) => f.company_id === row.company_id);
  const companyPages = data.pages.filter((p) => p.company_id === row.company_id);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside
      className="fixed inset-y-0 right-0 z-20 w-full max-w-[640px] overflow-y-auto border-l rule p-4 shadow-xl"
      style={{ background: "var(--panel)" }}
      role="dialog"
      aria-label={`Evidence for ${row.display_name}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{row.display_name}</h2>
          <div className="muted text-sm [overflow-wrap:anywhere]">
            {row.primary_domain ?? "no website identity"}
            {row.hq_city || row.hq_state ? `, ${[row.hq_city, row.hq_state].filter(Boolean).join(", ")}` : ""}
          </div>
        </div>
        <button className="btn shrink-0" onClick={onClose}>
          Close
        </button>
      </div>

      {row.status !== "done" ? (
        <p className="mt-4 text-sm">{row.status === "pending" ? "Not checked yet. Use Continue to gather its evidence." : row.error}</p>
      ) : (
        <>
          <section className="mt-4">
            <h3 className="font-semibold">
              Score {row.score} of 100, {GROUP_LABEL[row.result_group!].toLowerCase()}
            </h3>
            <p className="muted text-sm">{row.group_reason}</p>
            <ul className="mt-2 space-y-1 text-sm">
              {row.score_parts?.map((p) => (
                <li key={p.key}>
                  {p.reason} {p.link && <SourceLink href={p.link}>source</SourceLink>}
                </li>
              ))}
            </ul>
          </section>

          {row.missing && row.missing.length > 0 && (
            <section className="mt-4">
              <h3 className="font-semibold">Check before a first call</h3>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm">
                {row.missing.map((m) => (
                  <li key={m.part}>
                    {m.text} <span className="muted">({m.points_at_stake} points)</span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {row.flags.length > 0 && (
            <section className="mt-4 flex flex-wrap gap-1">
              {row.flags.map((f) => (
                <span key={f} className="badge badge-warn flag-badge">
                  {f}
                </span>
              ))}
            </section>
          )}

          <section className="mt-5">
            <h3 className="font-semibold">Financial figures</h3>
            {fin.length === 0 && <p className="muted text-sm">No revenue, EBITDA, SDE or net income figure was found on the fetched pages.</p>}
            <ul className="mt-1 space-y-3">
              {fin.map((f) => {
                const p = f.page_id ? pages.get(f.page_id) : undefined;
                return (
                  <li key={f.id} className="border-t rule pt-2 text-sm">
                    <FigureLine f={f} />
                    {f.derivation ? (
                      <div className="mt-1 space-y-0.5">
                        <div>{f.derivation.formula}</div>
                        <div className="muted">
                          Revenue {formatRange(f.derivation.revenue_low, f.derivation.revenue_high, f.currency)} (<SourceLink href={f.derivation.revenue_source_url}>source</SourceLink>) × margin{" "}
                          {(f.derivation.margin_low * 100).toFixed(1)}–{(f.derivation.margin_high * 100).toFixed(1)}% (
                          <SourceLink href={f.derivation.benchmark_source_url}>benchmark</SourceLink>, {f.derivation.benchmark_source_date})
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="quote mt-1">{f.quote}</div>
                        <div className="muted mt-1 flex flex-wrap gap-x-3 text-xs">
                          <span>As written: {f.original_text}</span>
                          <span>Named in source: {f.entity_name_in_source || "—"}</span>
                          <span>Retrieved {fmtDate(p?.retrieved_at)}</span>
                          <span>Source date {fmtDate(f.source_date)}</span>
                          {f.stale && <span>stale</span>}
                          {f.undated && <span>undated</span>}
                          {f.conflict && <span>conflicts with another figure</span>}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs">
                          <SourceLink href={f.source_url}>Open source page</SourceLink>
                          {f.page_id && p?.text_status === "ok" && <StoredText pageId={f.page_id} quote={f.quote} />}
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="mt-5">
            <h3 className="font-semibold">Company facts</h3>
            {facts.length === 0 && <p className="muted text-sm">No facts were extracted.</p>}
            <ul className="mt-1 space-y-3">
              {facts.map((f) => {
                const p = pages.get(f.page_id);
                return (
                  <li key={f.id} className="border-t rule pt-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{FIELD_LABEL[f.field]}</span>
                      <span>{f.field === "ownership" && f.ownership_type ? f.ownership_type.replace(/_/g, " ") : f.value}</span>
                      <VerifyBadge status={f.verification_status} reason={f.verification_reason} />
                    </div>
                    <div className="quote mt-1">{f.quote}</div>
                    <div className="muted mt-1 flex flex-wrap items-center gap-3 text-xs">
                      <SourceLink href={p?.url ?? null} />
                      <span>Retrieved {fmtDate(p?.retrieved_at)}</span>
                      {p?.text_status === "ok" && <StoredText pageId={f.page_id} quote={f.quote} />}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="mt-5">
            <h3 className="font-semibold">Pages read</h3>
            <ul className="mt-1 space-y-1 text-xs">
              {companyPages.map((p) => (
                <li key={p.id} className="flex flex-wrap gap-2">
                  <SourceLink href={p.url} />
                  <span className="muted">
                    {p.text_status === "ok" ? `${p.text_chars.toLocaleString()} chars` : p.text_status.replace(/_/g, " ")}, {fmtDate(p.retrieved_at)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </aside>
  );
}

function GroupTable({
  group,
  rows,
  data,
  onOpen,
  onSave,
}: {
  group: ResultGroup;
  rows: CompanyRow[];
  data: RunViewData;
  onOpen: (r: CompanyRow) => void;
  onSave: (r: CompanyRow) => void;
}) {
  const [open, setOpen] = useState(group !== "outside");
  const c = data.run.criteria;
  return (
    <section className="panel mt-4 overflow-hidden">
      <button className="flex w-full items-baseline gap-2 px-3 py-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="font-semibold">{GROUP_LABEL[group]}</span>
        <span className="muted">{rows.length}</span>
        <span className="muted ml-auto text-xs">{open ? "Hide" : "Show"}</span>
      </button>
      {open && rows.length > 0 && <p className="muted border-t rule px-3 py-2 text-xs lg:hidden">Scroll the table to see all columns, including flags.</p>}
      {open && rows.length > 0 && (
        <div className="relative min-w-0 overflow-x-auto focus-visible:outline-offset-[-2px]" tabIndex={0} role="region" aria-label={`${GROUP_LABEL[group]} results table`}>
          <table className="w-full border-t rule text-sm">
            <thead className="muted text-left text-xs">
              <tr>
                <th className="px-3 py-1.5 font-medium">Company</th>
                <th className="px-3 py-1.5 font-medium">Location</th>
                <th className="px-3 py-1.5 font-medium">Size</th>
                <th className="px-3 py-1.5 font-medium">Score</th>
                <th className="px-3 py-1.5 font-medium">Top reason</th>
                <th className="px-3 py-1.5 font-medium">Top gap</th>
                <th className="px-3 py-1.5 font-medium">Flags</th>
                <th className="px-3 py-1.5 font-medium">
                  <span className="sr-only">Save</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const fig = headlineFigure(
                  data.financial.filter((f) => f.company_id === r.company_id),
                  c,
                );
                const topPart = [...(r.score_parts ?? [])].sort((a, b) => b.points - a.points)[0];
                return (
                  <tr
                    key={r.company_id}
                    className="cursor-pointer border-t rule align-top hover:bg-[var(--bg)]"
                    onClick={() => onOpen(r)}
                    tabIndex={0}
                    onKeyDown={(e) => e.key === "Enter" && onOpen(r)}
                  >
                    <td className="px-3 py-2">
                      <div className="font-medium">{r.display_name}</div>
                      <div className="muted text-xs">{r.primary_domain ?? "no website identity"}</div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{[r.hq_city, r.hq_state].filter(Boolean).join(", ") || "—"}</td>
                    <td className="px-3 py-2 min-w-[220px]">{fig ? <FigureLine f={fig} /> : <span className="muted">no figure found</span>}</td>
                    <td className="px-3 py-2">{r.score_parts && <ScoreBar parts={r.score_parts} total={r.score ?? 0} />}</td>
                    <td className="px-3 py-2 max-w-[260px] text-xs">{group === "outside" ? r.group_reason : topPart?.reason}</td>
                    <td className="px-3 py-2 max-w-[220px] text-xs">{r.missing?.[0]?.text ?? "—"}</td>
                    <td className="px-3 py-2 max-w-[180px]">
                      <div className="flex flex-wrap gap-1">
                        {r.flags.map((f) => (
                          <span key={f} className="badge badge-warn flag-badge">
                            {f}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <button
                        className="text-lg leading-none"
                        style={{ color: r.saved ? "var(--s-evidence)" : "var(--rule-strong)" }}
                        aria-label={r.saved ? `Remove ${r.display_name} from shortlist` : `Save ${r.display_name} to shortlist`}
                        aria-pressed={r.saved}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSave(r);
                        }}
                      >
                        ★
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && rows.length === 0 && <p className="muted border-t rule px-3 py-2 text-sm">None in this group.</p>}
    </section>
  );
}

export default function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<RunViewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/runs/${encodeURIComponent(id)}`);
    if (r.status === 401) return (window.location.href = "/login");
    if (!r.ok) return setError(`Could not load this run (${r.status}).`);
    setData(await r.json());
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // The worker does the work; poll while a job for this run is waiting or running.
  const working = data?.job?.status === "queued" || data?.job?.status === "running";
  useEffect(() => {
    if (!working) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [working, load]);

  async function post(path: "continue" | "stop") {
    setBusy(true);
    setError(null);
    const r = await fetch(`/api/runs/${encodeURIComponent(id)}/${path}`, { method: "POST" });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) setError(d.error ?? `That did not work (${r.status}).`);
    await load();
  }

  async function toggleSave(row: CompanyRow) {
    const r = row.saved
      ? await fetch(`/api/shortlist?company_id=${encodeURIComponent(row.company_id)}`, { method: "DELETE" })
      : await fetch("/api/shortlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ company_id: row.company_id }) });
    if (r.ok) await load();
  }

  const grouped = useMemo(() => {
    const out = new Map<ResultGroup, CompanyRow[]>(GROUP_ORDER.map((g) => [g, []]));
    for (const r of data?.companies ?? []) if (r.status === "done" && r.result_group) out.get(r.result_group)!.push(r);
    for (const rows of out.values()) rows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || evidence(b) - evidence(a) || latest(b, data!) .localeCompare(latest(a, data!)));
    return out;
  }, [data]);

  if (error && !data) return <p style={{ color: "var(--bad)" }}>{error}</p>;
  if (!data) return <p className="muted">Loading run…</p>;

  const { run, companies, cost } = data;
  const pending = companies.filter((c) => c.status === "pending");
  const failed = companies.filter((c) => c.status === "failed");
  const skipped = companies.filter((c) => c.status === "skipped");
  const done = companies.filter((c) => c.status === "done");
  const atCap = companies.length >= data.limits.runCompanies;
  const selectedRow = companies.find((c) => c.company_id === selected) ?? null;
  const searched = run.log.filter((l) => l.line.startsWith("searched:"));
  const crit = run.criteria;

  const job = data.job;
  const jobActive = job?.status === "queued" || job?.status === "running";
  const statusLine = jobActive
    ? job!.kind === "run.discover"
      ? run.cursor?.market
        ? "Taking companies from the Market list…"
        : job!.status === "queued"
          ? "Waiting for the background worker to start searching…"
          : "Searching for companies in the background…"
      : `Checking companies in the background: ${done.length} of ${companies.length} done${failed.length ? `, ${failed.length} failed` : ""}.`
    : job?.status === "failed"
      ? `Background work failed after ${job.attempts} tries: ${job.last_error ?? "unknown error"}`
      : run.status === "complete" && companies.length === 0
      ? "No candidate companies were found for this thesis."
      : run.status === "complete"
        ? `Finished: ${done.length} checked${failed.length ? `, ${failed.length} failed` : ""}.`
        : run.status === "partial" || run.status === "limited" || run.status === "failed"
          ? run.stop_reason ?? `Stopped (${run.status}).`
          : `${done.length} of ${companies.length} candidates checked.`;

  return (
    <div>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">{run.thesis_text}</h1>
          {run.cursor?.market && (
            <p className="muted mt-1 text-sm">
              Companies from the{" "}
              <a href="/market" className="underline">
                Market
              </a>{" "}
              list: {run.cursor.market.summary}.
            </p>
          )}
          <div className="muted mt-1 flex flex-wrap gap-x-4 text-sm">
            <span>
              {METRIC_LABEL[crit.size_metric]} {sizeLabel(crit)}
              {crit.size_required ? "" : " (preferred)"}
            </span>
            <span>
              {crit.geography.description || "Any location"}
              {crit.geography_required ? "" : " (preferred)"}
            </span>
            <span>{[...crit.industry_keywords].slice(0, 4).join(", ")}</span>
            <span>Started {fmtDate(run.created_at)}</span>
          </div>
        </div>
        <div className="flex gap-2">
          <a className="btn" href={`/api/runs/${encodeURIComponent(id)}/export.csv`}>
            Export CSV
          </a>
        </div>
      </header>

      <div className="panel mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 px-3 py-2 text-sm">
        <span
          className={!jobActive && (run.status === "limited" || run.status === "failed" || job?.status === "failed") ? "font-medium" : ""}
          style={!jobActive && (run.status === "limited" || run.status === "failed" || job?.status === "failed") ? { color: "var(--bad)" } : undefined}
          aria-live="polite"
        >
          {statusLine}
        </span>
        <span className="muted">
          Cost so far ${cost.total_usd.toFixed(2)}: search fees ${cost.search_usd.toFixed(2)} ({cost.searches} searches), tokens ${cost.token_usd.toFixed(2)} (
          {(cost.input_tokens / 1000).toFixed(0)}k in, {(cost.output_tokens / 1000).toFixed(0)}k out), {cost.fetches} pages fetched
        </span>
        <ScoreLegend />
      </div>

      {companies.length === 0 && (
        <div className="panel mt-4 p-4 text-sm">
          <p className="font-medium">Nothing found yet.</p>
          <p className="muted mt-1">
            {searched.length
              ? "These searches returned no operating companies that fit:"
              : "No searches were recorded. The run may have stopped before searching."}
          </p>
          <ul className="mt-1 list-disc pl-5">
            {searched.map((l, i) => (
              <li key={i}>{l.line.replace(/^searched: /, "")}</li>
            ))}
          </ul>
          <p className="mt-2">Try Continue for another search round, or go back and broaden the thesis (a wider area or a different size metric).</p>
        </div>
      )}

      {GROUP_ORDER.map((g) => (
        <GroupTable key={g} group={g} rows={grouped.get(g)!} data={data} onOpen={(r) => setSelected(r.company_id)} onSave={toggleSave} />
      ))}

      {(pending.length > 0 || failed.length > 0 || skipped.length > 0) && (
        <section className="panel mt-4 px-3 py-2 text-sm">
          {pending.length > 0 && (
            <p>
              <span className="font-medium">Not checked yet ({pending.length}):</span> {pending.map((p) => p.display_name).join(", ")}
            </p>
          )}
          {failed.map((f) => (
            <p key={f.company_id} className="muted">
              {f.display_name}: {f.error}
            </p>
          ))}
          {skipped.map((f) => (
            <p key={f.company_id} className="muted">
              {f.display_name}: {f.error}
            </p>
          ))}
        </section>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {jobActive ? (
          <>
            <button className="btn" disabled={busy} onClick={() => post("stop")}>
              Stop after this batch
            </button>
            <span className="muted text-sm">This keeps running if you close the page. Finished companies appear as each one completes.</span>
          </>
        ) : (
          (pending.length > 0 || !atCap) && (
            <button className="btn btn-primary" disabled={busy} onClick={() => post("continue")}>
              {pending.length > 0 ? `Continue (${pending.length} left to check)` : "Search for more companies"}
            </button>
          )
        )}
        {error && <span style={{ color: "var(--bad)" }}>{error}</span>}
        <button className="btn ml-auto" onClick={() => setShowLog(!showLog)}>
          {showLog ? "Hide progress log" : `Show progress log (${run.log.length})`}
        </button>
      </div>

      {showLog && (
        <pre className="panel mt-2 max-h-80 overflow-auto p-3 text-xs" style={{ fontFamily: "inherit", whiteSpace: "pre-wrap" }}>
          {run.log.map((l) => `${l.at.slice(11, 19)}  ${l.line}`).join("\n") || "Nothing logged yet."}
        </pre>
      )}

      {selectedRow && <SidePanel row={selectedRow} data={data} onClose={() => setSelected(null)} />}
    </div>
  );
}

function evidence(r: CompanyRow): number {
  return r.score_parts?.find((p) => p.key === "evidence")?.points ?? 0;
}

function latest(r: CompanyRow, data: RunViewData): string {
  const dates = data.financial.filter((f) => f.company_id === r.company_id && f.source_date).map((f) => f.source_date!);
  return dates.sort().at(-1) ?? "";
}

function sizeLabel(c: Criteria): string {
  if (c.size_min === null && c.size_max === null) return "any size";
  if (c.size_max === null) return `${formatRange(c.size_min!, c.size_min!, c.currency)} or more`;
  if (c.size_min === null) return `up to ${formatRange(c.size_max, c.size_max, c.currency)}`;
  return formatRange(c.size_min, c.size_max, c.currency);
}
