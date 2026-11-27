"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { US_STATES } from "@/lib/geo";
import { describeFilters, marketFiltersFromParams } from "@/lib/market/filters";
import { METRICS, OWNERSHIP_PREFS, OWNERSHIP_TYPES, type Criteria } from "@/lib/types";
import { fmtDate } from "./ui";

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

function ChipList({ values, onChange, placeholder }: { values: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-1">
      {values.map((v) => (
        <span key={v} className="chip">
          {v}
          <button aria-label={`Remove ${v}`} className="muted" onClick={() => onChange(values.filter((x) => x !== v))}>
            ×
          </button>
        </span>
      ))}
      <input
        className="input w-36 py-0.5 text-xs"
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
    <div className="grid grid-cols-[150px_1fr] items-start gap-3 border-t rule py-2 first:border-t-0">
      <div className="muted pt-1 text-sm">{label}</div>
      <div>{children}</div>
    </div>
  );
}

function millions(n: number | null): string {
  return n === null ? "" : String(+(n / 1e6).toFixed(3));
}

function CriteriaEditor({ c, set }: { c: Criteria; set: (c: Criteria) => void }) {
  return (
    <div className="panel px-4 py-2">
      <Row label="Industry">
        <ChipList values={c.industry_keywords} onChange={(v) => set({ ...c, industry_keywords: v })} placeholder="Add keyword" />
      </Row>
      <Row label="Synonyms">
        <ChipList values={c.synonyms} onChange={(v) => set({ ...c, synonyms: v })} placeholder="Add synonym" />
      </Row>
      <Row label="Adjacent (half points)">
        <ChipList values={c.adjacent_keywords} onChange={(v) => set({ ...c, adjacent_keywords: v })} placeholder="Add adjacent" />
      </Row>
      <Row label="Size">
        <div className="flex flex-wrap items-center gap-2">
          <select className="input" value={c.size_metric} onChange={(e) => set({ ...c, size_metric: e.target.value as Criteria["size_metric"] })}>
            {METRICS.map((m) => (
              <option key={m} value={m}>
                {METRIC_LABEL[m]}
              </option>
            ))}
          </select>
          <span className="muted text-sm">from</span>
          <input
            className="input w-20"
            inputMode="decimal"
            value={millions(c.size_min)}
            onChange={(e) => set({ ...c, size_min: e.target.value ? Number(e.target.value) * 1e6 : null })}
          />
          <span className="muted text-sm">to</span>
          <input
            className="input w-20"
            inputMode="decimal"
            value={millions(c.size_max)}
            onChange={(e) => set({ ...c, size_max: e.target.value ? Number(e.target.value) * 1e6 : null })}
          />
          <span className="muted text-sm">million</span>
          <input className="input w-16" value={c.currency} maxLength={3} onChange={(e) => set({ ...c, currency: e.target.value.toUpperCase() })} />
          <label className="ml-3 inline-flex items-center gap-1 text-sm">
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
            value={c.geography.description}
            onChange={(e) => set({ ...c, geography: { ...c.geography, description: e.target.value } })}
          />
          <label className="inline-flex items-center gap-1 text-sm">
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
            <label key={t} className="flex items-center justify-between gap-2 text-sm">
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

type RunListItem = { id: string; thesis_text: string; status: string; stop_reason: string | null; created_at: string; companies: number; working: boolean; started_by: string | null };

export default function SearchPage() {
  const router = useRouter();
  const [thesis, setThesis] = useState("");
  const [criteria, setCriteria] = useState<Criteria | null>(null);
  const [busy, setBusy] = useState<null | "parse" | "run">(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [runs, setRuns] = useState<RunListItem[]>([]);
  // Set when the user came from the Market page: the run checks those companies instead of searching the web.
  const [market, setMarket] = useState<{ query: string; summary: string; total: number | null; cap: number | null } | null>(null);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search).get("market");
    if (query === null) return;
    const f = marketFiltersFromParams(new URLSearchParams(query));
    setMarket({ query, summary: describeFilters(f), total: null, cap: null });
    const fmt = (v: number) => `$${+(v / 1e6).toFixed(1)}M`;
    const size = f.revenueMin && f.revenueMax ? `, ${fmt(f.revenueMin)} to ${fmt(f.revenueMax)} revenue` : f.revenueMin ? `, over ${fmt(f.revenueMin)} revenue` : f.revenueMax ? `, under ${fmt(f.revenueMax)} revenue` : "";
    setThesis(`Texas HVAC contractors${size}`);
    fetch(`/api/market?${query}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setMarket((m) => m && { ...m, total: d.total, cap: d.run_cap }));
  }, []);

  function clearMarket() {
    setMarket(null);
    window.history.replaceState(null, "", "/");
  }

  useEffect(() => {
    fetch("/api/runs")
      .then((r) => (r.ok ? r.json() : { runs: [] }))
      .then((d) => setRuns(d.runs));
  }, []);

  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);

  async function parse() {
    setBusy("parse");
    setError(null);
    const r = await fetch("/api/criteria", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ thesis }) });
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    if (!r.ok) return setError(d.error ?? `Reading the thesis failed (${r.status}).`);
    setCriteria(d.criteria);
  }

  async function run() {
    if (!criteria) return;
    setBusy("run");
    setError(null);
    const r = await fetch("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ thesis, criteria, ...(market ? { market: market.query } : {}) }) });
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    if (!r.ok) return setError(d.error ?? `Starting the run failed (${r.status}).`);
    router.push(`/runs/${d.runId}`);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,760px)_1fr]">
      <section className="space-y-4">
        <div>
          <h1 className="text-xl font-semibold">Which companies should you look at first?</h1>
          <p className="muted mt-1">
            Describe the businesses you want to buy. The app searches the web, keeps the page text it read, checks every claim against that text, and ranks what it finds.
          </p>
        </div>
        {market && (
          <div className="panel p-3 text-sm" style={{ borderLeft: "3px solid var(--accent)" }}>
            <p className="font-medium">Starting from the Market list</p>
            <p className="mt-1">
              {market.summary}.{" "}
              {market.total === null
                ? ""
                : market.total === 0
                  ? "No companies match this filter."
                  : `${market.total.toLocaleString()} match. This run checks the first ${Math.min(market.total, market.cap ?? 12)} in that order instead of searching the web.`}
            </p>
            <p className="muted mt-1">
              Write the thesis you are testing them against; its size target decides which estimates count.{" "}
              <a href="/market" className="underline">
                Back to the Market
              </a>{" "}
              or{" "}
              <button className="underline" onClick={clearMarket}>
                search the web instead
              </button>
              .
            </p>
          </div>
        )}
        <div className="panel p-3">
          <textarea
            className="input min-h-[72px] w-full resize-y text-base"
            placeholder="US HVAC businesses, $2M to $10M EBITDA"
            value={thesis}
            onChange={(e) => {
              setThesis(e.target.value);
              setCriteria(null);
            }}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button className="btn btn-primary" disabled={thesis.trim().length < 5 || !!busy} onClick={parse}>
              {busy === "parse" ? `Reading thesis… ${elapsed}s` : "Read thesis"}
            </button>
            <span className="muted text-xs">Try:</span>
            {EXAMPLES.map((e) => (
              <button key={e} className="chip text-xs" onClick={() => { setThesis(e); setCriteria(null); }}>
                {e}
              </button>
            ))}
          </div>
        </div>

        {criteria && (
          <>
            <div className="flex items-baseline justify-between">
              <h2 className="font-semibold">Check the criteria before you run</h2>
              <span className="muted text-xs">Edit anything that was read wrong.</span>
            </div>
            <CriteriaEditor c={criteria} set={setCriteria} />
            <div className="flex items-center gap-3">
              <button className="btn btn-primary" disabled={!!busy} onClick={run}>
                {busy === "run" ? "Starting…" : market ? "Check these companies" : "Find companies"}
              </button>
              <span className="muted text-xs">
                {market
                  ? "Takes them from the Market list, then checks them 3 at a time. Each run is capped at $3 and 25 searches."
                  : "Finds up to 12 candidates, then you check them 3 at a time. Each run is capped at $3 and 25 searches."}
              </span>
            </div>
          </>
        )}
        {busy === "run" && !market && (
          <p className="muted text-sm">Discovery writes up to 4 search queries, runs them, and picks candidates from the results. It usually takes under a minute.</p>
        )}
        {error && (
          <p className="panel p-3 text-sm" style={{ color: "var(--bad)", background: "var(--bad-bg)" }}>
            {error}
          </p>
        )}
      </section>

      <aside className="space-y-2">
        <h2 className="font-semibold">Recent runs</h2>
        {runs.length === 0 ? (
          <p className="muted text-sm">No runs yet. Read a thesis to start one.</p>
        ) : (
          <ul className="panel divide-y" style={{ borderColor: "var(--rule)" }}>
            {runs.map((r) => (
              <li key={r.id} className="px-3 py-2" style={{ borderColor: "var(--rule)" }}>
                <Link href={`/runs/${r.id}`} className="font-medium">
                  {r.thesis_text}
                </Link>
                <div className="muted text-xs">
                  {fmtDate(r.created_at)}, {r.companies} companies, {r.working ? "working in the background" : r.status}
                  {r.started_by ? `, started by ${r.started_by}` : ""}
                  {r.stop_reason ? `: ${r.stop_reason}` : ""}
                </div>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}
