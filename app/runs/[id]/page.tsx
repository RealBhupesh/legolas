"use client";
import Link from "next/link";
import { use, useEffect, useMemo, useRef, useState } from "react";
import { formatRange } from "@/lib/money";
import { GROUP_ORDER } from "@/lib/score";
import type { CompanyFact, Criteria, FinancialFact, MissingItem, ResultGroup, ScorePart } from "@/lib/types";
import { invalidate, prefetch, send, useApi } from "../../api-client";
import { FactList, figureText, FinancialList, METRIC_LABEL, PageList, type PageRef } from "../../evidence";
import { Icon } from "../../icons";
import { ago, Empty, ErrorNote, GROUP_SHORT, GroupBadge, PageHeader, SaveButton, ScoreBar, ScoreBreakdown, Skeleton, Tabs } from "../../ui";

interface CompanyRow {
  company_id: string;
  position: number;
  status: "pending" | "done" | "failed" | "skipped";
  error: string | null;
  result_group: ResultGroup | null;
  score: number | null;
  score_parts: ScorePart[] | null;
  missing: MissingItem[] | null;
  flags: string[];
  group_reason: string | null;
  display_name: string;
  primary_domain: string | null;
  hq_city: string | null;
  hq_state: string | null;
  saved: boolean;
}
type LogLine = { at: string; line: string };
interface RunViewData {
  run: { id: string; thesis_text: string; criteria: Criteria; status: string; stop_reason: string | null; log: LogLine[]; created_at: string; cursor?: { market?: { summary: string }; list?: { id: string; name: string } } };
  companies: CompanyRow[];
  pages: Array<PageRef & { company_id: string | null }>;
  facts: CompanyFact[];
  financial: FinancialFact[];
  cost: { total_usd: number; search_usd: number; token_usd: number; searches: number; fetches: number };
  limits: { runCompanies: number };
  job: { status: "queued" | "running" | "done" | "failed" | "cancelled"; kind: string; attempts: number; last_error: string | null } | null;
}
type Filter = "all" | ResultGroup;

/** The figure shown in the Size column: the one that matters for the thesis metric. */
function headlineFigure(fin: FinancialFact[], c: Criteria): FinancialFact | null {
  const rank = (f: FinancialFact) =>
    (f.metric === c.size_metric ? 0 : 10) + (f.verification_status === "source_states" ? 0 : 5) + (f.source_type === "our_calculation" ? 1 : 0);
  return [...fin].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

export default function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const url = `/api/runs/${encodeURIComponent(id)}`;
  const { data, error: loadError } = useApi<RunViewData>(url);
  // The worker does the work; poll while a job for this run is waiting or running.
  const active = data?.job?.status === "queued" || data?.job?.status === "running";
  useApi(url, { pollMs: active ? 3000 : null });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");

  const { byGroup, figures } = useMemo(() => {
    const byGroup = new Map<ResultGroup, CompanyRow[]>(GROUP_ORDER.map((g) => [g, []]));
    const fin = new Map<string, FinancialFact[]>();
    for (const f of data?.financial ?? []) fin.set(f.company_id, [...(fin.get(f.company_id) ?? []), f]);
    for (const r of data?.companies ?? []) if (r.status === "done" && r.result_group) byGroup.get(r.result_group)!.push(r);
    const evidence = (r: CompanyRow) => r.score_parts?.find((p) => p.key === "evidence")?.points ?? 0;
    const latest = (r: CompanyRow) => (fin.get(r.company_id) ?? []).map((f) => f.source_date ?? "").sort().at(-1) ?? "";
    for (const rows of byGroup.values()) rows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || evidence(b) - evidence(a) || latest(b).localeCompare(latest(a)));
    return { byGroup, figures: fin };
  }, [data]);

  if (!data) return loadError ? <ErrorNote>{loadError}</ErrorNote> : <Skeleton rows={8} />;

  async function post(path: "continue" | "stop") {
    setBusy(true);
    setError(null);
    try {
      await send("POST", `${url}/${path}`);
    } catch (e) {
      setError((e as Error).message);
    }
    invalidate("/api/runs");
    setBusy(false);
  }

  const { run, companies, cost, job } = data;
  const crit = run.criteria;
  const done = companies.filter((c) => c.status === "done");
  const waiting = companies.filter((c) => c.status === "pending");
  const problems = companies.filter((c) => c.status === "failed" || c.status === "skipped");
  const rows = filter === "all" ? GROUP_ORDER.flatMap((g) => byGroup.get(g)!) : byGroup.get(filter)!;
  const at = rows.findIndex((r) => r.company_id === selected);
  const checked = companies.length - waiting.length;

  return (
    <div>
      <PageHeader
        title={run.thesis_text}
        sub={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusBadge run={run} job={job} />
            <span>
              {METRIC_LABEL[crit.size_metric]} {sizeLabel(crit)}
            </span>
            <span>{crit.geography.description || "Any location"}</span>
            <span>Started {ago(run.created_at)}</span>
          </span>
        }
      >
        <Link className="btn" href={`/?from=${encodeURIComponent(id)}`} title="Start a new run from these criteria">
          <Icon name="copy" size={14} />
          Reuse
        </Link>
        <a className="btn" href={`${url}/export.csv`}>
          <Icon name="download" size={14} />
          Export
        </a>
        {active ? (
          <button className="btn" disabled={busy} onClick={() => post("stop")} title="Finishes the companies being checked now, then stops">
            <Icon name="stop" size={12} fill />
            Stop
          </button>
        ) : (
          (waiting.length > 0 || companies.length < data.limits.runCompanies) && (
            <button className="btn btn-primary" disabled={busy} onClick={() => post("continue")}>
              {waiting.length > 0 ? `Check ${waiting.length} more` : "Find more companies"}
            </button>
          )
        )}
      </PageHeader>
      {(error || loadError) && (
        <div className="mb-4">
          <ErrorNote>{error ?? loadError}</ErrorNote>
        </div>
      )}
      {active && companies.length > 0 && (
        <div className="mb-6 h-1 overflow-hidden rounded-full" style={{ background: "var(--off-bg)" }} role="progressbar" aria-valuemin={0} aria-valuemax={companies.length} aria-valuenow={checked} aria-label="Companies checked">
          <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.max(3, (checked / companies.length) * 100)}%`, background: "var(--accent)" }} />
        </div>
      )}

      <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_272px]">
        <div className="min-w-0">
          <Tabs<Filter>
            value={filter}
            onChange={setFilter}
            tabs={[{ key: "all", label: "All", count: done.length }, ...GROUP_ORDER.map((g) => ({ key: g, label: GROUP_SHORT[g], count: byGroup.get(g)!.length }))]}
          />
          {rows.length > 0 ? (
            <div className="relative overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th>{METRIC_LABEL[crit.size_metric]}</th>
                    <th>Score</th>
                    <th className="hidden xl:table-cell">Next step</th>
                    <th>
                      <span className="sr-only">Pipeline</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const fig = headlineFigure(figures.get(r.company_id) ?? [], crit);
                    const text = fig && figureText(fig);
                    return (
                      <tr key={r.company_id} className="link" onClick={() => setSelected(r.company_id)}>
                        <td className="min-w-[200px]">
                          <button className="text-left font-medium" aria-haspopup="dialog">
                            {r.display_name}
                          </button>
                          <div className="muted mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                            {filter === "all" && <GroupBadge group={r.result_group!} />}
                            {[r.hq_city, r.hq_state].filter(Boolean).join(", ") || r.primary_domain || "No website"}
                            {r.flags.length > 0 && (
                              <span title={r.flags.join("\n")} style={{ color: "var(--warn)" }}>
                                {r.flags.length === 1 ? "1 flag" : `${r.flags.length} flags`}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap">
                          {text ? (
                            <>
                              <span className="inline-flex items-center gap-1 font-medium">
                                {text.amount}
                                {fig!.verification_status === "source_states" && (
                                  <span style={{ color: "var(--ok)" }} title="The source states this">
                                    <Icon name="check" size={12} />
                                    <span className="sr-only">Source states this</span>
                                  </span>
                                )}
                              </span>
                              <div className="muted text-xs">{text.label}</div>
                            </>
                          ) : (
                            <span className="muted">Not found</span>
                          )}
                        </td>
                        <td>{r.score_parts && <ScoreBar parts={r.score_parts} total={r.score ?? 0} />}</td>
                        <td className="muted hidden max-w-[240px] text-xs xl:table-cell">{r.result_group === "outside" ? r.group_reason : r.missing?.[0]?.text ?? "—"}</td>
                        <td className="text-right">
                          <SaveButton companyId={r.company_id} name={r.display_name} saved={r.saved} onError={setError} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : done.length > 0 ? (
            <p className="muted py-8 text-center text-[13px]">No companies in this group.</p>
          ) : active ? (
            companies.length === 0 ? <Skeleton rows={5} /> : <p className="muted py-6 text-[13px]">Results appear here as each company is checked.</p>
          ) : companies.length === 0 ? (
            <Empty icon="search" title="No companies found">
              Try another search round, or <Link href={`/?from=${encodeURIComponent(id)}`}>widen the criteria</Link>: a larger area or a different size metric.
            </Empty>
          ) : (
            <p className="muted py-6 text-[13px]">Nothing has been checked yet.</p>
          )}

          {filter === "all" && (waiting.length > 0 || problems.length > 0) && (
            <section className="mt-8">
              <h2 className="mb-1">{waiting.length > 0 ? "Up next" : "Not checked"}</h2>
              <ul className="text-[13px]">
                {[...waiting, ...problems].map((c) => (
                  <li key={c.company_id} className="rule flex flex-wrap items-baseline gap-x-3 border-b py-2">
                    <span className={c.status === "pending" ? "font-medium" : "muted"}>{c.display_name}</span>
                    <span className="muted min-w-0 text-xs">{c.status === "pending" ? c.primary_domain ?? "" : c.error}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="lg:sticky lg:top-8 lg:max-h-[calc(100vh-4rem)] lg:overflow-y-auto">
          <h2 className="mb-3">Activity</h2>
          <Activity log={run.log} live={active ? liveText(data, checked) : null} />
          <h2 className="mb-2 mt-8">Details</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            <dt className="muted">Cost</dt>
            <dd title={`Search $${cost.search_usd.toFixed(2)}, model $${cost.token_usd.toFixed(2)}`}>${cost.total_usd.toFixed(2)}</dd>
            <dt className="muted">Searches</dt>
            <dd>{cost.searches}</dd>
            <dt className="muted">Pages read</dt>
            <dd>{cost.fetches}</dd>
            <dt className="muted">Industry</dt>
            <dd>{crit.industry_keywords.slice(0, 5).join(", ") || "Any"}</dd>
            {run.cursor?.list && (
              <>
                <dt className="muted">Source</dt>
                <dd>
                  List: <Link href={`/lists/${run.cursor.list.id}`}>{run.cursor.list.name}</Link>
                </dd>
              </>
            )}
            {run.cursor?.market && (
              <>
                <dt className="muted">Source</dt>
                <dd>
                  <Link href="/market">Market</Link>: {run.cursor.market.summary}
                </dd>
              </>
            )}
          </dl>
        </aside>
      </div>

      {at >= 0 && <Drawer row={rows[at]} data={data} onClose={() => setSelected(null)} onMove={(d) => rows[at + d] && setSelected(rows[at + d].company_id)} position={`${at + 1} of ${rows.length}`} onError={setError} />}
    </div>
  );
}

function StatusBadge({ run, job }: Pick<RunViewData, "run" | "job">) {
  if (job?.status === "queued" || job?.status === "running")
    return (
      <span className="badge badge-ok" aria-live="polite">
        <span className="live h-1.5 w-1.5 rounded-full bg-current" />
        Working
      </span>
    );
  if (job?.status === "failed") return <span className="badge badge-bad">Failed after {job.attempts} tries: {(job.last_error ?? "unknown error").slice(0, 90)}</span>;
  if (run.status === "complete") return <span className="badge badge-off">Finished</span>;
  if (run.status === "failed") return <span className="badge badge-bad">{run.stop_reason ?? "Failed"}</span>;
  if (run.status === "limited" || run.status === "partial") return <span className="badge badge-warn !whitespace-normal">{run.stop_reason ?? "Stopped early"}</span>;
  return <span className="badge badge-off">Paused</span>;
}

function liveText({ job, run, companies }: RunViewData, checked: number): string {
  if (job!.kind !== "run.discover") return `Checking companies, ${checked} of ${companies.length} done`;
  if (run.cursor?.list) return "Taking companies from your list";
  if (run.cursor?.market) return "Taking companies from the Market list";
  return job!.status === "queued" ? "Waiting for a worker" : "Searching for companies";
}

/** Turn the run's log into steps: searches, companies found, companies checked. */
function steps(log: LogLine[]) {
  const out: Array<{ at: string; title: string; sub?: string; names?: string[] }> = [];
  for (const { at, line } of log) {
    const searched = /^searched: "(.*)" -> (.*)$/.exec(line);
    const found = /^candidate: (.*?)(?: \([^()]*\))?(?: \[.*\])?$/.exec(line);
    const read = /^(.*): (\d+) claims extracted, (\d+) verified/.exec(line);
    const last = out.at(-1);
    if (searched) out.push({ at, title: searched[1], sub: `Searched, ${searched[2]}` });
    else if (found && last?.names) last.names.push(found[1]);
    else if (found) out.push({ at, title: "", names: [found[1]] });
    else if (read) out.push({ at, title: read[1], sub: `${read[3]} of ${read[2]} claims verified` });
    else out.push({ at, title: line[0].toUpperCase() + line.slice(1) });
  }
  return out.map((s) => (s.names ? { ...s, title: `Found ${s.names.length} ${s.names.length === 1 ? "company" : "companies"}`, sub: s.names.join(", ") } : s));
}

function Activity({ log, live }: { log: LogLine[]; live: string | null }) {
  const items = useMemo(() => steps(log), [log]);
  if (!items.length && !live) return <p className="muted text-[13px]">Nothing logged yet.</p>;
  return (
    <ol className="text-[13px]">
      {items.map((s, i) => (
        <li key={i} className="relative pb-4 pl-5 last:pb-0">
          {(i < items.length - 1 || live) && <span className="absolute bottom-0 left-[3px] top-3 w-px" style={{ background: "var(--rule)" }} />}
          <span className="absolute left-0 top-[7px] h-[7px] w-[7px] rounded-full" style={{ background: "var(--rule-strong)" }} />
          <span className="block break-words">{s.title}</span>
          <span className="muted block break-words text-xs">
            {s.sub ? `${s.sub} · ` : ""}
            <time dateTime={s.at}>{new Date(s.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
          </span>
        </li>
      ))}
      {live && (
        <li className="relative pl-5 font-medium" aria-live="polite">
          <span className="live absolute left-0 top-[7px] h-[7px] w-[7px] rounded-full" style={{ background: "var(--accent)" }} />
          {live}
          <span className="muted block text-xs font-normal">You can close this page. Work carries on.</span>
        </li>
      )}
    </ol>
  );
}

function Drawer({ row, data, position, onClose, onMove, onError }: { row: CompanyRow; data: RunViewData; position: string; onClose: () => void; onMove: (d: 1 | -1) => void; onError: (m: string) => void }) {
  const ref = useRef<HTMLElement>(null);
  const { pages, facts, fin, own } = useMemo(
    () => ({
      pages: new Map(data.pages.map((p) => [p.id, p])),
      facts: data.facts.filter((f) => f.company_id === row.company_id),
      fin: data.financial.filter((f) => f.company_id === row.company_id),
      own: data.pages.filter((p) => p.company_id === row.company_id),
    }),
    [data, row.company_id],
  );
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => opener?.focus?.();
  }, []);
  useEffect(() => {
    // Braces matter: newer browsers return a promise from scrollTo, and React would call it as a cleanup.
    ref.current?.scrollTo(0, 0);
  }, [row.company_id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || (e.target as HTMLElement).closest?.("input, textarea, select")) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "j" || e.key === "k") onMove(e.key === "j" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onMove]);
  const section = "rule border-t px-5 py-5 sm:px-6";
  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/20" onClick={onClose} />
      <aside
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Evidence for ${row.display_name}`}
        className="drawer fixed inset-y-0 right-0 z-40 w-full max-w-[600px] overflow-y-auto outline-none"
        style={{ background: "var(--panel)", boxShadow: "var(--shadow-pop)" }}
      >
        <div className="rule sticky top-0 z-10 flex items-center gap-1 border-b px-3 py-2" style={{ background: "var(--panel)" }}>
          <button className="icon-btn" onClick={() => onMove(-1)} aria-label="Previous company" title="Previous (k)">
            <Icon name="left" />
          </button>
          <button className="icon-btn" onClick={() => onMove(1)} aria-label="Next company" title="Next (j)">
            <Icon name="right" />
          </button>
          <span className="muted text-xs">{position}</span>
          <span className="ml-auto" />
          <SaveButton companyId={row.company_id} name={row.display_name} saved={row.saved} onError={onError} />
          <Link className="btn btn-ghost" href={`/companies/${row.company_id}`} onPointerEnter={() => prefetch(`/api/companies/${row.company_id}`)}>
            Open company
          </Link>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="px-5 py-5 sm:px-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl">{row.display_name}</h2>
              <div className="muted text-[13px]">{[row.primary_domain ?? "No website", [row.hq_city, row.hq_state].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</div>
            </div>
            <div className="text-right">
              <div className="text-2xl font-semibold leading-none">{row.score}</div>
              <div className="muted mt-1 text-xs">of 100</div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
            <GroupBadge group={row.result_group!} />
            <span className="muted">{row.group_reason}</span>
          </div>
          {row.flags.length > 0 && (
            <ul className="mt-3 rounded-lg px-3 py-2 text-[13px]" style={{ color: "var(--warn)", background: "var(--warn-bg)" }}>
              {row.flags.map((f) => (
                <li key={f}>{f[0].toUpperCase() + f.slice(1)}</li>
              ))}
            </ul>
          )}
        </div>
        <section className={section}>
          <h3 className="mb-3">Why this score</h3>
          <ScoreBreakdown parts={row.score_parts ?? []} />
        </section>
        {!!row.missing?.length && (
          <section className={section}>
            <h3 className="mb-2">Before a first call</h3>
            <ul className="space-y-1.5 text-[13px]">
              {row.missing.map((m) => (
                <li key={m.part} className="flex justify-between gap-4">
                  <span>{m.text}</span>
                  <span className="muted shrink-0">{m.points_at_stake} pts</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className={section}>
          <h3 className="mb-2">Financial figures</h3>
          <FinancialList items={fin} pages={pages} />
        </section>
        <section className={section}>
          <h3 className="mb-2">Company facts</h3>
          <FactList items={facts} pages={pages} />
        </section>
        <section className={section}>
          <h3 className="mb-2">Pages read</h3>
          <PageList pages={own} />
        </section>
      </aside>
    </>
  );
}

function sizeLabel(c: Criteria): string {
  if (c.size_min === null && c.size_max === null) return "any size";
  if (c.size_max === null) return `${formatRange(c.size_min!, c.size_min!, c.currency)} or more`;
  if (c.size_min === null) return `up to ${formatRange(c.size_max, c.size_max, c.currency)}`;
  return formatRange(c.size_min, c.size_max, c.currency);
}
