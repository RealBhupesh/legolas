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
};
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
  counties: Array<{ county: string; n: number }>;
};
type Job = { kind: string; status: string; attempts: number; last_error: string | null; created_at: string; finished_at: string | null };
type Data = { stats: Stats; total: number; page: number; page_size: number; companies: Company[]; jobs: Job[]; can_manage: boolean };

const ENTITY: Record<string, string> = { CL: "LLC", CT: "Corporation", PL: "LP", CP: "Professional corp.", CF: "Foreign corp.", CI: "Foreign LLC", PF: "Foreign LP" };
const JOB_LABEL: Record<string, string> = { "market.import_tx_hvac": "License and registry import", "market.find_websites": "Website search" };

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
  const [filters, setFilters] = useState({ q: "", county: "", website: "", kind: "business", formed_before: "", page: 1 });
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

  async function queue(path: "import" | "websites") {
    setNotice(null);
    const r = await fetch(`/api/market/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: path === "websites" ? JSON.stringify({ limit: batch }) : "{}",
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) setNotice(d.error ?? `That did not work (${r.status}).`);
    else setNotice(path === "import" ? "Import queued. It takes a few minutes and costs nothing." : `Website search queued for ${batch} companies, at most $${d.max_search_usd.toFixed(2)} in search fees.`);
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
        <span className="muted ml-auto">{data.total.toLocaleString()} companies</span>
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
                      <td colSpan={5} className="px-3 pb-3 text-sm">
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
