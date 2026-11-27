"use client";
import { Fragment, useCallback, useEffect, useState } from "react";

type Company = {
  id: string;
  display_name: string;
  county: string | null;
  hq_city: string | null;
  zip: string | null;
  formed_on: string | null;
  entity_type: string | null;
  naics: string | null;
  primary_domain: string | null;
  website_url: string | null;
  website_checked_at: string | null;
  website_basis: string | null;
  licenses: string[] | null;
  classes: string[] | null;
  holders: string[] | null;
  sole_proprietor: boolean;
  size_method: "ppp" | "model" | null;
  size_confidence: string | null;
  revenue_low: number | null;
  revenue_high: number | null;
  payroll: number | null;
  employees: number | null;
  basis_year: number | null;
  size_detail: SizeDetail | null;
};
type SizeDetail = {
  formula: string;
  loan?: { number: string; approved: string; draw: string; amount: number; jobs_reported: number | null; borrower: string; address: string; naics: string };
  other_loans?: number;
  flags?: string[];
  cross_check?: string | null;
  check?: string;
  caution: string;
  benchmark: { source: string; source_url: string };
};
type SizeModel = { fitted_at: string; n_train: number; n_test: number; within_50: number; baseline_within_50: number; range_coverage: number; passed: boolean };
type Stats = {
  companies: number;
  sole_proprietors: number;
  with_registry: number;
  with_formed_on: number;
  website_checked: number;
  with_website: number;
  multi_license: number;
  licenses: number;
  last_import: string | null;
  with_ppp: number;
  with_model: number;
  size_model: SizeModel | null;
  counties: Array<{ county: string; n: number }>;
};
type Job = { kind: string; status: string; attempts: number; last_error: string | null; created_at: string; finished_at: string | null };
type Data = { stats: Stats; total: number; page: number; page_size: number; companies: Company[]; jobs: Job[]; can_manage: boolean; run_cap: number };

const ENTITY: Record<string, string> = { CL: "LLC", CT: "Corporation", PL: "LP", CP: "Professional corp.", CF: "Foreign corp.", CI: "Foreign LLC", PF: "Foreign LP" };
const JOB_LABEL: Record<string, string> = {
  "market.import_tx_hvac": "License and registry import",
  "market.find_websites": "Website search",
  "market.import_ppp": "PPP loan download",
  "market.estimate_sizes": "Size estimates",
};

function money(v: number) {
  return v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : `$${Math.round(v / 1e3)}k`;
}

function pct(n: number, d: number) {
  return d ? `${Math.round((n / d) * 100)}%` : "0%";
}
function holderName(h: string) {
  const m = /^([^,]+),\s*(.+)$/.exec(h);
  const s = m ? `${m[2]} ${m[1]}` : h;
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}
function title(s: string) {
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function MarketPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filters, setFilters] = useState({ q: "", county: "", website: "", kind: "business", formed_before: "", revenue_min: "", revenue_max: "", size: "", sort: "licenses", page: 1 });
  const [batch, setBatch] = useState(25);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, String(v));
    const r = await fetch(`/api/market?${p}`);
    if (r.status === 401) return (window.location.href = "/login");
    if (!r.ok) return setError(`Could not load the market (${r.status}).`);
    setError(null);
    setData(await r.json());
  }, [filters]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const working = data?.jobs.some((j) => j.status === "queued" || j.status === "running");
  useEffect(() => {
    if (!working) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [working, load]);

  async function queue(path: "import" | "websites" | "sizes", download = false) {
    setNotice(null);
    const r = await fetch(`/api/market/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: path === "websites" ? JSON.stringify({ limit: batch }) : path === "sizes" ? JSON.stringify({ download }) : "{}",
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) setNotice(d.error ?? `That did not work (${r.status}).`);
    else
      setNotice(
        path === "import"
          ? "Import queued. It takes a few minutes and costs nothing."
          : path === "sizes"
            ? download
              ? "PPP download queued. It reads about 5 GB from SBA and takes 20–30 minutes. Free."
              : "Size estimates queued. They take under a minute."
            : `Website search queued for ${batch} companies, at most $${d.max_search_usd.toFixed(2)} in search fees.`,
      );
    load();
  }

  const set = (k: keyof typeof filters, v: string | number) => setFilters((f) => ({ ...f, [k]: v, page: k === "page" ? Number(v) : 1 }));

  if (error && !data) return <p style={{ color: "var(--bad)" }}>{error}</p>;
  if (!data) return <p className="muted">Loading the market…</p>;
  const s = data.stats;
  const pages = Math.max(1, Math.ceil(data.total / data.page_size));
  const businesses = s.companies - s.sole_proprietors;

  return (
    <div>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Texas HVAC contractors</h1>
          <p className="muted mt-1 text-sm">
            Every current Texas A/C contractor license, grouped into companies and joined to the Comptroller&apos;s franchise-tax registry.
            {s.last_import ? ` Last import ${new Date(s.last_import).toLocaleString()}.` : " Not imported yet."}
          </p>
        </div>
        {data.can_manage && (
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn" onClick={() => queue("import")} disabled={working}>
              {s.last_import ? "Refresh licenses" : "Import licenses"}
            </button>
            <label className="muted flex items-center gap-1 text-sm">
              Find websites for
              <select id="website-batch" className="input" value={batch} onChange={(e) => setBatch(Number(e.target.value))}>
                {[10, 25, 50, 100, 200].map((n) => (
                  <option key={n} value={n}>
                    {n} (≤ ${(n * 0.008).toFixed(2)})
                  </option>
                ))}
              </select>
            </label>
            <button className="btn btn-primary" onClick={() => queue("websites")} disabled={working || !s.companies}>
              Find websites
            </button>
            <button
              className="btn"
              onClick={() => queue("sizes", s.with_ppp === 0)}
              disabled={working || !s.companies}
              title={s.with_ppp === 0 ? "Streams SBA's public PPP loan files (about 5 GB) and keeps the Texas HVAC loans" : "Re-links stored PPP loans and refits the size model"}
            >
              {s.with_ppp === 0 ? "Load PPP size data" : "Recompute sizes"}
            </button>
          </div>
        )}
      </header>
      {notice && <p className="mt-2 text-sm">{notice}</p>}

      {data.jobs[0] && (
        <p className="muted mt-2 text-sm" aria-live="polite">
          {JOB_LABEL[data.jobs[0].kind] ?? data.jobs[0].kind}:{" "}
          {data.jobs[0].status === "running"
            ? "running in the background…"
            : data.jobs[0].status === "queued"
              ? "waiting to start…"
              : data.jobs[0].status === "failed"
                ? `failed (${data.jobs[0].last_error ?? "unknown error"})`
                : `finished ${data.jobs[0].finished_at ? new Date(data.jobs[0].finished_at).toLocaleString() : ""}`}
        </p>
      )}

      {s.companies > 0 && (
        <div className="panel mt-4 grid gap-x-6 gap-y-2 px-3 py-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <div className="text-lg font-semibold">{s.companies.toLocaleString()}</div>
            <div className="muted">companies from {s.licenses.toLocaleString()} licenses</div>
          </div>
          <div>
            <div className="text-lg font-semibold">{businesses.toLocaleString()}</div>
            <div className="muted">trade under a business name ({s.sole_proprietors.toLocaleString()} under the holder&apos;s own name)</div>
          </div>
          <div>
            <div className="text-lg font-semibold">{s.multi_license.toLocaleString()}</div>
            <div className="muted">hold more than one contractor license</div>
          </div>
          <div>
            <div className="text-lg font-semibold">{pct(s.with_registry, businesses)}</div>
            <div className="muted">of businesses matched to the state registry</div>
          </div>
          <div>
            <div className="text-lg font-semibold">{s.with_formed_on.toLocaleString()}</div>
            <div className="muted">with a formation date</div>
          </div>
          <div>
            <div className="text-lg font-semibold">
              {s.with_website.toLocaleString()} of {s.website_checked.toLocaleString()}
            </div>
            <div className="muted">checked so far have a confirmed website</div>
          </div>
        </div>
      )}
      {s.companies > 0 && (s.with_ppp > 0 || s.size_model) && (
        <p className="muted mt-2 text-sm">
          Size estimates: {s.with_ppp.toLocaleString()} companies from their own PPP loan (payroll in 2019–20)
          {s.size_model && (
            <>
              . A model from license, age and registry signals put {pct(s.size_model.within_50 * s.size_model.n_test, s.size_model.n_test)} of{" "}
              {s.size_model.n_test} held-back firms within ±50% (guessing the median: {pct(s.size_model.baseline_within_50 * s.size_model.n_test, s.size_model.n_test)}).{" "}
              {s.size_model.passed
                ? "It passed the 70% check."
                : "It failed the 70% check, so it gives no estimates: license count, firm age and entity type do not predict payroll."}
            </>
          )}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="block">
          <span className="muted">Name</span>
          <input id="f-q" className="input mt-1 block w-56" value={filters.q} onChange={(e) => set("q", e.target.value)} placeholder="Search names" />
        </label>
        <label className="block">
          <span className="muted">County</span>
          <select id="f-county" className="input mt-1 block" value={filters.county} onChange={(e) => set("county", e.target.value)}>
            <option value="">All counties</option>
            {s.counties.map((c) => (
              <option key={c.county} value={c.county}>
                {title(c.county)} ({c.n})
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="muted">Kind</span>
          <select id="f-kind" className="input mt-1 block" value={filters.kind} onChange={(e) => set("kind", e.target.value)}>
            <option value="business">Business names</option>
            <option value="sole">Holder&apos;s own name</option>
            <option value="">Everyone</option>
          </select>
        </label>
        <label className="block">
          <span className="muted">Website</span>
          <select id="f-website" className="input mt-1 block" value={filters.website} onChange={(e) => set("website", e.target.value)}>
            <option value="">Any</option>
            <option value="yes">Confirmed website</option>
            <option value="no">No website yet</option>
          </select>
        </label>
        <label className="block">
          <span className="muted">Formed before</span>
          <input id="f-formed" className="input mt-1 block w-24" inputMode="numeric" placeholder="e.g. 2000" value={filters.formed_before} onChange={(e) => set("formed_before", e.target.value.replace(/\D/g, "").slice(0, 4))} />
        </label>
        <fieldset className="block">
          <legend className="muted">Estimated revenue, $M</legend>
          <div className="mt-1 flex items-center gap-1">
            <input id="f-rev-min" aria-label="Minimum estimated revenue in millions" className="input w-16" inputMode="decimal" placeholder="min" value={filters.revenue_min} onChange={(e) => set("revenue_min", e.target.value.replace(/[^\d.]/g, "").slice(0, 6))} />
            <span className="muted">to</span>
            <input id="f-rev-max" aria-label="Maximum estimated revenue in millions" className="input w-16" inputMode="decimal" placeholder="max" value={filters.revenue_max} onChange={(e) => set("revenue_max", e.target.value.replace(/[^\d.]/g, "").slice(0, 6))} />
          </div>
        </fieldset>
        <label className="block">
          <span className="muted">Size basis</span>
          <select id="f-size" className="input mt-1 block" value={filters.size} onChange={(e) => set("size", e.target.value)}>
            <option value="">Any</option>
            <option value="ppp">Own PPP loan</option>
            <option value="any">Any usable estimate</option>
          </select>
        </label>
        <label className="block">
          <span className="muted">Sort</span>
          <select id="f-sort" className="input mt-1 block" value={filters.sort} onChange={(e) => set("sort", e.target.value)}>
            <option value="licenses">Most licenses</option>
            <option value="size">Largest estimate</option>
          </select>
        </label>
        <span className="muted ml-auto">{data.total.toLocaleString()} companies</span>
        {data.total > 0 && (
          <a
            className="btn btn-primary"
            href={`/?market=${encodeURIComponent(new URLSearchParams(Object.entries(filters).filter(([k, v]) => v && k !== "page").map(([k, v]) => [k, String(v)])).toString())}`}
            title="Start a run that checks these companies, in this order, against a thesis"
          >
            Check the top {Math.min(data.total, data.run_cap)}
          </a>
        )}
      </div>

      {s.companies === 0 ? (
        <div className="panel mt-4 p-4 text-sm">
          <p className="font-medium">{working ? "The import is running." : "No market data yet."}</p>
          <p className="muted mt-1">
            {working
              ? "Companies appear here when it finishes, usually within 5 minutes. You can leave this page."
              : data.can_manage
                ? "Use Import licenses to load every current Texas A/C contractor license. It is free public data and takes a few minutes."
                : "Ask an admin to import the Texas license data."}
          </p>
        </div>
      ) : (
        <div className="panel mt-3 overflow-x-auto">
          <table className="w-full text-sm" style={{ fontVariantNumeric: "tabular-nums" }}>
            <thead className="muted text-left text-xs">
              <tr>
                <th className="px-3 py-1.5 font-medium">Company</th>
                <th className="px-3 py-1.5 font-medium">Where</th>
                <th className="px-3 py-1.5 font-medium">Licenses</th>
                <th className="px-3 py-1.5 font-medium">Formed</th>
                <th className="px-3 py-1.5 font-medium">Est. revenue</th>
                <th className="px-3 py-1.5 font-medium">Website</th>
              </tr>
            </thead>
            <tbody>
              {data.companies.map((c) => (
                <Fragment key={c.id}>
                  <tr className="border-t rule cursor-pointer align-top" onClick={() => setOpen(open === c.id ? null : c.id)}>
                    <td className="px-3 py-2">
                      <button className="text-left font-medium" aria-expanded={open === c.id}>
                        {c.display_name}
                      </button>
                      {c.entity_type && <span className="muted ml-2 text-xs">{ENTITY[c.entity_type] ?? c.entity_type}</span>}
                    </td>
                    <td className="px-3 py-2">{[c.hq_city, c.county ? `${title(c.county)} County` : "Out of state"].filter(Boolean).join(", ")}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {c.licenses?.length ?? 0}
                      {c.classes?.length ? <span className="muted"> · class {c.classes.join("/")}</span> : null}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{c.formed_on ? c.formed_on.slice(0, 4) : <span className="muted">Unknown</span>}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {c.revenue_low != null && c.revenue_high != null ? (
                        <span className={c.size_confidence === "low confidence" ? "muted" : undefined}>
                          {money(c.revenue_low)}–{money(c.revenue_high)}
                          <span className="muted text-xs">
                            {" "}
                            {c.size_method === "ppp" ? `PPP ${c.basis_year ?? ""}` : c.size_confidence === "low confidence" ? "weak model" : "model"}
                          </span>
                        </span>
                      ) : (
                        <span className="muted">None</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {c.website_url ? (
                        <a href={c.website_url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
                          {c.primary_domain}
                        </a>
                      ) : c.website_checked_at ? (
                        <span className="muted">None found</span>
                      ) : (
                        <span className="muted">Not checked</span>
                      )}
                    </td>
                  </tr>
                  {open === c.id && (
                    <tr className="align-top">
                      <td colSpan={6} className="px-3 pb-3 text-sm">
                        <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
                          <dt className="muted">License holders</dt>
                          <dd>{(c.holders ?? []).map(holderName).join(", ") || "Not listed"}</dd>
                          <dt className="muted">License numbers</dt>
                          <dd>{(c.licenses ?? []).join(", ")}</dd>
                          {c.zip && (
                            <>
                              <dt className="muted">Registry address</dt>
                              <dd>{[c.hq_city, c.zip].filter(Boolean).join(" ")}</dd>
                            </>
                          )}
                          {c.formed_on && (
                            <>
                              <dt className="muted">Formed</dt>
                              <dd>{c.formed_on.slice(0, 10)} (Texas Secretary of State charter date)</dd>
                            </>
                          )}
                          {c.naics && (
                            <>
                              <dt className="muted">Industry code</dt>
                              <dd>NAICS {c.naics}</dd>
                            </>
                          )}
                          {c.website_basis && (
                            <>
                              <dt className="muted">Website check</dt>
                              <dd>{c.website_basis}</dd>
                            </>
                          )}
                          {c.size_detail && c.revenue_low != null && c.revenue_high != null && (
                            <>
                              <dt className="muted">Size estimate</dt>
                              <dd>
                                {money(c.revenue_low)}–{money(c.revenue_high)} revenue
                                {c.employees ? `, ${c.employees} jobs reported` : ""}. {c.size_detail.caution}
                                <span className="muted block">{c.size_detail.formula}.</span>
                                {c.size_detail.loan && (
                                  <span className="muted block">
                                    SBA loan {c.size_detail.loan.number}, {c.size_detail.loan.draw} draw, approved {c.size_detail.loan.approved}, to {c.size_detail.loan.borrower} ({c.size_detail.loan.address}), NAICS{" "}
                                    {c.size_detail.loan.naics}
                                    {c.size_detail.other_loans ? `; ${c.size_detail.other_loans} other loan${c.size_detail.other_loans > 1 ? "s" : ""} on file` : ""}.
                                  </span>
                                )}
                                {c.size_detail.cross_check && <span className="muted block">Check: {c.size_detail.cross_check}.</span>}
                                {c.size_detail.check && <span className="muted block">Model check: {c.size_detail.check}.</span>}
                                {!!c.size_detail.flags?.length && <span className="block">Note: {c.size_detail.flags.join("; ")}.</span>}
                                <a className="block text-xs" href={c.size_detail.benchmark.source_url} target="_blank" rel="noreferrer noopener">
                                  Industry ratios: {c.size_detail.benchmark.source}
                                </a>
                              </dd>
                            </>
                          )}
                        </dl>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <button className="btn" disabled={data.page <= 1} onClick={() => set("page", data.page - 1)}>
            Previous
          </button>
          <span className="muted">
            Page {data.page} of {pages}
          </span>
          <button className="btn" disabled={data.page >= pages} onClick={() => set("page", data.page + 1)}>
            Next
          </button>
        </div>
      )}
    </div>
  );
}
