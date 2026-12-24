"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { US_STATES } from "@/lib/geo";
import { marketDef } from "@/lib/market/markets";
import { describeFilters, marketFiltersFromParams } from "@/lib/market/filters";
import { METRICS, OWNERSHIP_PREFS, OWNERSHIP_TYPES, type Criteria } from "@/lib/types";
import { invalidate, prefetch, send, useApi } from "./api-client";
import { Icon } from "./icons";
import { RunDot, type RunListItem } from "./shell";
import { UrlQuery } from "./url-query";
import { ago, Empty, ErrorNote, Skeleton } from "./ui";

const METRIC_LABEL = { revenue: "Revenue", ebitda: "EBITDA", sde: "SDE", net_income: "Net income" } as const;
const OWN_LABEL: Record<string, string> = {
  independent: "Independent (founder or family)",
  pe_backed: "PE-backed",
  vc_backed: "VC-backed",
  subsidiary: "Subsidiary",
  public: "Public",
  employee_owned: "Employee-owned",
  unknown: "Unknown",
};
const EXAMPLES = [
  "US HVAC businesses, $2M to $10M EBITDA",
  "Texas commercial landscaping, $5M-20M revenue",
  "Midwest specialty food distributors, $10M-50M revenue",
];

const RUN_STATUS: Record<string, string> = { running: "Paused", partial: "Partly done", complete: "Finished", limited: "Hit a limit", failed: "Failed" };

function ChipList({ values, onChange, placeholder }: { values: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-1">
      {values.map((v) => (
        <span key={v} className="chip">
          {v}
          <button aria-label={`Remove ${v}`} className="muted" onClick={() => onChange(values.filter((x) => x !== v))}>
            <Icon name="x" size={11} />
          </button>
        </span>
      ))}
      <input
        className="input !min-h-7 w-36 py-0"
        aria-label={placeholder}
        placeholder={placeholder}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && draft.trim()) {
            e.preventDefault();
            if (!values.includes(draft.trim())) onChange([...values, draft.trim()]);
            setDraft("");
          }
        }}
      />
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rule grid items-start gap-x-4 gap-y-1.5 border-t py-3 first:border-t-0 sm:grid-cols-[140px_1fr]">
      <div className="pt-1 text-[13px] font-medium">{label}</div>
      <div>{children}</div>
    </div>
  );
}

function millions(n: number | null): string {
  return n === null ? "" : String(+(n / 1e6).toFixed(3));
}

function CriteriaEditor({ c, set }: { c: Criteria; set: (c: Criteria) => void }) {
  return (
    <div className="panel px-4 py-1 text-left">
      <Row label="Industry">
        <ChipList values={c.industry_keywords} onChange={(v) => set({ ...c, industry_keywords: v })} placeholder="Add keyword" />
      </Row>
      <Row label="Synonyms">
        <ChipList values={c.synonyms} onChange={(v) => set({ ...c, synonyms: v })} placeholder="Add synonym" />
      </Row>
      <Row label="Related (half points)">
        <ChipList values={c.adjacent_keywords} onChange={(v) => set({ ...c, adjacent_keywords: v })} placeholder="Add adjacent" />
      </Row>
      <Row label="Size">
        <div className="flex flex-wrap items-center gap-2">
          <select className="input" aria-label="Size metric" value={c.size_metric} onChange={(e) => set({ ...c, size_metric: e.target.value as Criteria["size_metric"] })}>
            {METRICS.map((m) => (
              <option key={m} value={m}>
                {METRIC_LABEL[m]}
              </option>
            ))}
          </select>
          <span className="muted text-[13px]">from</span>
          <input
            className="input w-20"
            inputMode="decimal"
            aria-label="Minimum size in millions"
            value={millions(c.size_min)}
            onChange={(e) => set({ ...c, size_min: e.target.value ? Number(e.target.value) * 1e6 : null })}
          />
          <span className="muted text-[13px]">to</span>
          <input
            className="input w-20"
            inputMode="decimal"
            aria-label="Maximum size in millions"
            value={millions(c.size_max)}
            onChange={(e) => set({ ...c, size_max: e.target.value ? Number(e.target.value) * 1e6 : null })}
          />
          <span className="muted text-[13px]">million</span>
          <input className="input w-16" aria-label="Currency" value={c.currency} maxLength={3} onChange={(e) => set({ ...c, currency: e.target.value.toUpperCase() })} />
          <label className="ml-3 inline-flex items-center gap-1 text-[13px]">
            <input type="checkbox" checked={c.size_required} onChange={(e) => set({ ...c, size_required: e.target.checked })} />
            Required
          </label>
        </div>
        <p className="muted mt-1 text-xs">Only a figure for this exact metric can satisfy the size range. Other metrics are shown but never substituted.</p>
      </Row>
      <Row label="Geography">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="input w-56"
            aria-label="Geography"
            value={c.geography.description}
            onChange={(e) => set({ ...c, geography: { ...c.geography, description: e.target.value } })}
          />
          <label className="inline-flex items-center gap-1 text-[13px]">
            <input type="checkbox" checked={c.geography_required} onChange={(e) => set({ ...c, geography_required: e.target.checked })} />
            Required
          </label>
        </div>
        <div className="mt-2">
          <ChipList
            values={c.geography.states}
            onChange={(v) =>
              set({ ...c, geography: { ...c.geography, states: v.map((s) => s.toUpperCase()).filter((s) => US_STATES[s]) } })
            }
            placeholder="Add state (TX)"
          />
          {c.geography.states.length === 0 && <p className="muted mt-1 text-xs">No states listed: anywhere in {c.geography.country || "the US"}.</p>}
        </div>
      </Row>
      <Row label="Ownership">
        <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
          {OWNERSHIP_TYPES.map((t) => (
            <label key={t} className="flex items-center justify-between gap-2 text-[13px]">
              <span>{OWN_LABEL[t]}</span>
              <select
                className="input py-0.5"
                value={c.ownership[t]}
                onChange={(e) => set({ ...c, ownership: { ...c.ownership, [t]: e.target.value } as Criteria["ownership"] })}
              >
                {OWNERSHIP_PREFS.map((p) => (
                  <option key={p} value={p}>
                    {p[0].toUpperCase() + p.slice(1)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <p className="muted mt-1 text-xs">A filter on your thesis, not a sign that owners want to sell. Exclude removes that type from the main groups.</p>
      </Row>
    </div>
  );
}

type ListSource = { id: string; name: string; total: number | null; cap: number };
type MarketSource = { query: string; summary: string; total: number | null; cap: number | null };

export default function SearchPage() {
  const router = useRouter();
  const [thesis, setThesis] = useState("");
  const [criteria, setCriteria] = useState<Criteria | null>(null);
  const [busy, setBusy] = useState<null | "parse" | "run">(null);
  const [error, setError] = useState<string | null>(null);
  // Set when the user came from the Market page: the run checks those companies instead of searching the web.
  const [market, setMarket] = useState<MarketSource | null>(null);
  // Set when the user came from an imported list: the run checks those companies.
  const [list, setList] = useState<ListSource | null>(null);
  const { data, error: runsError } = useApi<{ runs: RunListItem[] }>("/api/runs");
  const runs = data?.runs;

  // Links can start this page from a typed thesis (?thesis), a past run (?from) or a Market filter (?market).
  const keepText = useRef(false);
  function start(search: string) {
    if (keepText.current) return void (keepText.current = false);
    const params = new URLSearchParams(search);
    setThesis((params.get("thesis") ?? "").slice(0, 500));
    setCriteria(null);
    setMarket(null);
    setList(null);
    setError(null);
    const from = params.get("from");
    if (from)
      fetch(`/api/runs/${encodeURIComponent(from)}`)
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((d) => {
          setThesis(d.run.thesis_text);
          setCriteria(d.run.criteria);
        })
        .catch(() => setError("Could not load that run's criteria."));
    const listId = params.get("list");
    if (listId) {
      setList({ id: listId, name: "your list", total: null, cap: 12 });
      send<{ list: { name: string }; companies: unknown[]; run_cap: number }>("GET", `/api/lists/${encodeURIComponent(listId)}`)
        .then((d) => setList((l) => l && { ...l, name: d.list.name, total: d.companies.length, cap: d.run_cap }))
        .catch((e: Error) => (setList(null), setError(e.message)));
      return;
    }
    const query = params.get("market");
    if (query === null) return;
    const f = marketFiltersFromParams(new URLSearchParams(query));
    setMarket({ query, summary: describeFilters(f), total: null, cap: null });
    const fmt = (v: number) => `$${+(v / 1e6).toFixed(1)}M`;
    const size = f.revenueMin && f.revenueMax ? `, ${fmt(f.revenueMin)} to ${fmt(f.revenueMax)} revenue` : f.revenueMin ? `, over ${fmt(f.revenueMin)} revenue` : f.revenueMax ? `, under ${fmt(f.revenueMax)} revenue` : "";
    setThesis(`${marketDef(f.market!).title}${size}`);
    fetch(`/api/market?${query}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setMarket((m) => m && { ...m, total: d.total, cap: d.run_cap }))
      .catch(() => {});
  }

  function edit(text: string) {
    setThesis(text);
    setCriteria(null);
  }

  async function act(kind: "parse" | "run", fn: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }
  const ready = thesis.trim().length >= 5 && !busy;
  const parse = () => ready && act("parse", async () => setCriteria((await send<{ criteria: Criteria }>("POST", "/api/criteria", { thesis })).criteria));
  const run = () =>
    criteria &&
    act("run", async () => {
      const d = await send<{ runId: string }>("POST", "/api/runs", { thesis, criteria, ...(market ? { market: market.query } : list ? { list: list.id } : {}) });
      invalidate("/api/runs");
      router.push(`/runs/${d.runId}`);
    });

  return (
    <div>
      <UrlQuery onChange={start} />
      <section className="mx-auto max-w-[720px] pt-4 sm:pt-14">
        <h1 className="mb-5 text-center text-[1.75rem]">What do you want to buy?</h1>
        {list && (
          <div className="mb-3 rounded-lg px-3 py-2.5 text-[13px]" style={{ background: "var(--accent-bg)" }}>
            <p>
              <span className="font-medium">From a list:</span> {list.name}
              {list.total !== null && `, ${list.total.toLocaleString()} ${list.total === 1 ? "company" : "companies"}. ${list.total > list.cap ? `This run checks ${list.cap} of them, starting with ones not checked before` : "This run checks all of them"}`}.
            </p>
            <p className="muted mt-1">Describe what you want to buy, so each company can be scored against it.</p>
          </div>
        )}
        {market && (
          <div className="mb-3 rounded-lg px-3 py-2.5 text-[13px]" style={{ background: "var(--accent-bg)" }}>
            <p>
              <span className="font-medium">From the Market:</span> {market.summary}.{" "}
              {market.total === 0
                ? "No companies match this filter."
                : market.total !== null &&
                  `${market.total.toLocaleString()} match. This run checks the first ${Math.min(market.total, market.cap ?? 12)} in that order instead of searching the web.`}
            </p>
            <p className="muted mt-1">
              The size target in your thesis decides which estimates count.{" "}
              <button
                className="underline"
                onClick={() => {
                  setMarket(null);
                  keepText.current = true;
                  window.history.replaceState(null, "", "/");
                }}
              >
                Search the web instead
              </button>
            </p>
          </div>
        )}
        <div className="panel overflow-hidden focus-within:border-[var(--accent)]" style={{ borderRadius: 14, boxShadow: "0 8px 30px -12px light-dark(rgb(20 40 34 / .18), rgb(0 0 0 / .6))" }}>
          <textarea
            aria-label="Describe the businesses you want to buy"
            className="block min-h-[84px] w-full resize-none bg-transparent px-4 pt-3.5 text-[15px] outline-none"
            style={{ fieldSizing: "content" } as React.CSSProperties}
            maxLength={500}
            placeholder="US HVAC businesses, $2M to $10M EBITDA"
            value={thesis}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!criteria) parse();
              }
            }}
          />
          <div className="flex items-center gap-3 px-3 pb-3 pl-4">
            <span className="muted text-xs" aria-live="polite">
              {busy === "parse" ? "Reading your thesis…" : "Industry, size and place. You check the criteria before anything runs."}
            </span>
            <button className="btn btn-primary ml-auto !h-8 !w-8 shrink-0 !p-0" aria-label="Read thesis" title="Read thesis (Enter)" disabled={!ready || !!criteria} onClick={parse}>
              {busy === "parse" ? <span className="live">…</span> : <Icon name="up" />}
            </button>
          </div>
        </div>

        {!criteria && !market && !list && (
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {EXAMPLES.map((e) => (
              <button key={e} className="chip muted" onClick={() => edit(e)}>
                {e}
              </button>
            ))}
          </div>
        )}
        {error && (
          <div className="mt-3">
            <ErrorNote>{error}</ErrorNote>
          </div>
        )}

        {criteria && (
          <div className="mt-6">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2>Check the criteria</h2>
              <span className="muted text-xs">Fix anything that was read wrong.</span>
            </div>
            <CriteriaEditor c={criteria} set={setCriteria} />
            <div className="sticky bottom-0 mt-3 flex flex-wrap items-center gap-3 py-3" style={{ background: "var(--bg)" }}>
              <button className="btn btn-primary" disabled={!!busy || market?.total === 0} onClick={run}>
                {busy === "run" ? "Starting…" : market || list ? "Check these companies" : "Find companies"}
              </button>
              <span className="muted text-xs">Up to 12 companies, checked in the background. Each run stops at its spend cap.</span>
            </div>
          </div>
        )}
      </section>

      {!criteria && (
        <section className="mx-auto mt-14 max-w-[960px]">
          <h2 className="mb-1">Recent runs</h2>
          {runsError && !runs ? (
            <ErrorNote>{runsError}</ErrorNote>
          ) : !runs ? (
            <Skeleton rows={4} />
          ) : runs.length === 0 ? (
            <Empty icon="search" title="No runs yet">
              Describe what you want to buy above, or start from the <Link href="/market">Market</Link>.
            </Empty>
          ) : (
            <div className="relative overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Thesis</th>
                    <th>Status</th>
                    <th>Companies</th>
                    <th className="hidden sm:table-cell">Started by</th>
                    <th className="text-right">When</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.slice(0, 8).map((r) => (
                    <tr key={r.id} className="link" onClick={() => router.push(`/runs/${r.id}`)} onPointerEnter={() => prefetch(`/api/runs/${r.id}`)}>
                      <td className="max-w-[46vw] sm:max-w-[420px]">
                        <Link href={`/runs/${r.id}`} className="block truncate font-medium" style={{ color: "var(--ink)" }} title={r.thesis_text}>
                          {r.thesis_text}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap" title={r.stop_reason ?? undefined}>
                        <span className="inline-flex items-center gap-2">
                          <RunDot run={r} />
                          {r.working ? "Working" : RUN_STATUS[r.status] ?? r.status}
                        </span>
                      </td>
                      <td>{r.companies}</td>
                      <td className="muted hidden sm:table-cell">{r.started_by ?? "—"}</td>
                      <td className="muted whitespace-nowrap text-right">{ago(r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
