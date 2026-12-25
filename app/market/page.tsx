"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidate, prefetch, send, useApi } from "../api-client";
import { Icon } from "../icons";
import { UrlQuery } from "../url-query";
import { describeEvent } from "@/lib/events";
import { areaName, DEFAULT_MARKET, isMarket, MARKET_IDS, marketDef, type MarketDef, type MarketId } from "@/lib/market/markets";
import { ago, Empty, ErrorNote, money, PageHeader, Popover, SaveButton, SignalBadge, Skeleton, Tabs, titleCase, type SaleSignals } from "../ui";

type Company = {
  id: string;
  display_name: string;
  county: string | null;
  hq_city: string | null;
  hq_state: string | null;
  phone: string | null;
  formed_on: string | null;
  entity_type: string | null;
  primary_domain: string | null;
  website_url: string | null;
  website_checked_at: string | null;
  licenses: string[] | null;
  classes: string[] | null;
  size_method: "ppp" | "model" | null;
  size_confidence: string | null;
  revenue_low: number | null;
  revenue_high: number | null;
  basis_year: number | null;
  signal_tier: SaleSignals["tier"];
  signal_caution: string | null;
  signals: SaleSignals["signals"] | null;
  saved: boolean;
};
type SizeModel = { n_test: number; within_50: number; baseline_within_50: number; passed: boolean };
type Stats = {
  companies: number;
  sole_proprietors: number;
  with_registry: number;
  with_formed_on: number;
  website_checked: number;
  with_website: number;
  with_phone: number;
  multi_license: number;
  licenses: number;
  last_import: string | null;
  with_ppp: number;
  size_model: SizeModel | null;
  counties: Array<{ county: string; n: number }>;
};
type Job = { kind: string; status: string; last_error: string | null; finished_at: string | null };
type View = { id: string; name: string; query: string; user_id: string };
type Data = { market: MarketId; markets: Partial<Record<MarketId, number>>; ppp_loaded: boolean; stats: Stats; total: number; page: number; page_size: number; companies: Company[]; views: View[]; jobs: Job[]; can_manage: boolean; run_cap: number };
type Change = { id: string; kind: string; detected_at: string; data: Record<string, unknown>; company_id: string; display_name: string; county: string | null; hq_city: string | null; saved: boolean };

const JOB_LABEL: Record<string, string> = {
  "market.weekly_refresh": "The weekly refresh",
  "market.signals": "Working out sale signals",
  "market.import": "License import",
  "market.import_tx_hvac": "License import",
  "market.find_websites": "Website search",
  "market.import_ppp": "PPP loan download",
  "market.estimate_sizes": "Size estimates",
};
const DEFAULTS = { market: DEFAULT_MARKET as string, q: "", county: "", website: "", kind: "business", formed_before: "", revenue_min: "", revenue_max: "", size: "", signals: "", sort: "licenses", page: "" };
type Filters = typeof DEFAULTS;
const TABS = ["companies", "changes", "coverage"] as const;
type Tab = (typeof TABS)[number];

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "0%");

/** The filter as query text, with empty values left out. "kind" is always kept: no value means everyone. */
function toQuery(f: Filters, page = true): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if ((v || k === "kind") && (page || k !== "page") && !(k === "sort" && v === "licenses") && !(k === "market" && v === DEFAULT_MARKET)) p.set(k, v);
  return p.toString();
}
function fromQuery(q: string): Filters {
  const p = new URLSearchParams(q);
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, p.get(k) ?? d])) as Filters;
}

export default function MarketPage() {
  const router = useRouter();
  // Null until the address bar has been read, so the first request already carries its filter.
  const [filters, setFilters] = useState<Filters | null>(null);
  const [tab, setTab] = useState<Tab>("companies");
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [name, setName] = useState("");

  const written = useRef<string | null>(null);
  function readUrl(search: string) {
    if (search === written.current) return;
    const p = new URLSearchParams(search);
    const f = fromQuery(search);
    setFilters(f);
    setName(f.q);
    const t = p.get("tab") as Tab;
    setTab(TABS.includes(t) ? t : "companies");
  }
  const query = filters && toQuery(filters);
  useEffect(() => {
    if (query === null) return;
    const p = new URLSearchParams(query === toQuery(DEFAULTS) ? "" : query);
    if (tab !== "companies") p.set("tab", tab);
    const search = (written.current = p.toString());
    if (search !== window.location.search.slice(1)) window.history.replaceState(null, "", search ? `/market?${search}` : "/market");
  }, [query, tab]);

  const url = query === null ? null : `/api/market?${query}`;
  const { data, error, stale } = useApi<Data>(url, { keep: true });
  const working = data?.jobs.some((j) => j.status === "queued" || j.status === "running") ?? false;
  useApi(url, { pollMs: working ? 5000 : null });

  const set = useCallback((patch: Partial<Filters>) => setFilters((f) => f && { ...f, page: "", ...patch }), []);
  const fail = useCallback((text: string) => setNotice({ text, bad: true }), []);
  // Typing waits for a short pause; every other filter applies at once.
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) return;
    const t = setTimeout(() => ((typed.current = false), set({ q: name })), 180);
    return () => clearTimeout(t);
  }, [name, set]);

  const watcher = <UrlQuery onChange={readUrl} />;
  if (!data || !filters)
    return (
      <>
        {watcher}
        {error ? <ErrorNote>{error}</ErrorNote> : <Skeleton rows={12} />}
      </>
    );

  const s = data.stats;
  const market = isMarket(filters.market) ? filters.market : DEFAULT_MARKET;
  const def = marketDef(market);
  const blank = { ...DEFAULTS, market };
  const pages = Math.max(1, Math.ceil(data.total / data.page_size));
  const shareable = toQuery(filters, false);
  const goTo = (page: number) => toQuery({ ...filters, page: page > 1 ? String(page) : "" });
  function apply(f: Filters) {
    typed.current = false;
    setName(f.q);
    setFilters(f);
  }

  async function queue(path: "import" | "websites" | "sizes", body: Record<string, unknown>, done: (d: Record<string, unknown>) => string) {
    setNotice(null);
    try {
      setNotice({ text: done(await send("POST", `/api/market/${path}`, body)) });
    } catch (e) {
      fail((e as Error).message);
    }
    invalidate("/api/market");
  }

  return (
    <div>
      {watcher}
      <PageHeader title={def.title} sub={<JobLine job={data.jobs[0]} lastImport={s.last_import} />}>
        <MarketPicker value={market} sizes={data.markets} onPick={(m) => apply({ ...DEFAULTS, market: m })} />
        {data.can_manage && <ManageMenu market={market} pppLoaded={data.ppp_loaded} stats={s} working={working} queue={queue} />}
        {s.companies > 0 && (
          <>
            <a className="btn" href={`/api/market/export.csv?${shareable}`} title={`Export ${data.total.toLocaleString()} companies`}>
              <Icon name="download" size={14} />
              Export
            </a>
            {data.total > 0 && (
              <Link className="btn btn-primary hover:no-underline" style={{ color: "var(--accent-ink)" }} href={`/?market=${encodeURIComponent(shareable)}`} title="Start a run that checks these companies, in this order, against a thesis">
                Check the top {Math.min(data.total, data.run_cap)}
              </Link>
            )}
          </>
        )}
      </PageHeader>
      {(notice || error) && (
        <div className="mb-4" role="status">
          {notice && !notice.bad && !error ? (
            <p className="rounded-lg px-3 py-2 text-[13px]" style={{ background: "var(--accent-bg)" }}>
              {notice.text}
            </p>
          ) : (
            <ErrorNote>{error ?? notice!.text}</ErrorNote>
          )}
        </div>
      )}

      {s.companies === 0 ? (
        <Empty icon="market" title={working ? "The import is running" : "No market data yet"}>
          {working ? (
            "Companies appear here when it finishes, usually within 5 minutes. You can leave this page."
          ) : data.can_manage ? (
            <>
              Load all current {def.records}. It is free public data and takes a few minutes.
              <button className="btn btn-primary mx-auto mt-4 !flex" onClick={() => queue("import", { market }, () => "Import queued. It takes a few minutes and costs nothing.")}>
                Import licenses
              </button>
            </>
          ) : (
            `Ask an admin to import the ${def.short} licenses.`
          )}
        </Empty>
      ) : (
        <>
          <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: "companies", label: "Companies", count: data.total }, { key: "changes", label: "Changes" }, { key: "coverage", label: "Coverage" }]} />
          {tab === "changes" && <Changes market={market} def={def} onError={fail} />}
          {tab === "coverage" && (
            <Coverage
              s={s}
              def={def}
              onCounty={(county) => {
                apply({ ...blank, county });
                setTab("companies");
              }}
            />
          )}
          {tab === "companies" && (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <div className="relative">
                  <span className="muted pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2">
                    <Icon name="search" size={13} />
                  </span>
                  <input
                    aria-label="Search company names"
                    className="input w-52 !pl-8"
                    placeholder="Search names"
                    value={name}
                    onChange={(e) => {
                      typed.current = true;
                      setName(e.target.value);
                    }}
                  />
                </div>
                <FilterBar f={filters} set={set} def={def} counties={s.counties} />
                {shareable !== toQuery(blank) && (
                  <button className="btn btn-ghost !min-h-7 !px-2" onClick={() => apply(blank)}>
                    Clear
                  </button>
                )}
                <div className="ml-auto flex items-center gap-2">
                  <Views views={data.views} current={shareable} onPick={(q) => apply(fromQuery(q))} onError={fail} />
                  <select className="input" aria-label="Sort by" value={filters.sort} onChange={(e) => set({ sort: e.target.value })}>
                    <option value="licenses">Most licenses</option>
                    <option value="size">Largest estimate</option>
                    <option value="signals">Strongest signals</option>
                  </select>
                </div>
              </div>

              <div className="relative overflow-x-auto transition-opacity" style={{ opacity: stale ? 0.55 : 1 }} aria-busy={stale}>
                {data.companies.length === 0 ? (
                  <Empty icon="search" title="No companies match">
                    Remove a filter to see more.
                  </Empty>
                ) : (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Company</th>
                        <th>Location</th>
                        <th>Licenses</th>
                        <th>{def.state === "TX" ? "Formed" : "Licensed since"}</th>
                        <th>Est. revenue</th>
                        <th>Sale signals</th>
                        <th>Website</th>
                        <th>
                          <span className="sr-only">Pipeline</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.companies.map((c) => (
                        <tr key={c.id} className="link" onClick={() => router.push(`/companies/${c.id}`)} onPointerEnter={() => prefetch(`/api/companies/${c.id}`)}>
                          <td className="min-w-[200px]">
                            <Link href={`/companies/${c.id}`} prefetch={false} className="font-medium" style={{ color: "var(--ink)" }} onClick={(e) => e.stopPropagation()}>
                              {c.display_name}
                            </Link>
                          </td>
                          <td className="whitespace-nowrap">{placeOf(c, def)}</td>
                          <td className="whitespace-nowrap">
                            {c.licenses?.length ?? 0}
                            {c.classes?.length ? <span className="muted"> class {c.classes.join("/")}</span> : null}
                          </td>
                          <td>{c.formed_on ? c.formed_on.slice(0, 4) : <Dash label="Unknown" />}</td>
                          <td className="whitespace-nowrap">
                            {c.revenue_low != null && c.revenue_high != null && c.size_confidence !== "low confidence" ? (
                              <span title={c.size_method === "ppp" ? `From its own PPP loan, ${c.basis_year ?? ""}` : "From a model"}>
                                {money(c.revenue_low)}–{money(c.revenue_high)}
                              </span>
                            ) : (
                              <Dash label="No estimate" />
                            )}
                          </td>
                          <td>
                            {c.signal_tier || c.signal_caution ? <SignalBadge tier={c.signal_tier} caution={c.signal_caution} reasons={c.signals?.map((x) => x.text)} /> : <Dash label="Few or none" />}
                          </td>
                          <td>
                            {c.website_url ? (
                              <a href={c.website_url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
                                {c.primary_domain}
                              </a>
                            ) : (
                              <Dash label={c.website_checked_at ? "None found" : "Not checked"} />
                            )}
                          </td>
                          <td className="text-right">
                            <SaveButton companyId={c.id} name={c.display_name} saved={c.saved} onError={fail} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              {pages > 1 && (
                <div className="mt-4 flex items-center gap-2 text-[13px]">
                  <span className="muted mr-auto">
                    {((data.page - 1) * data.page_size + 1).toLocaleString()}–{Math.min(data.total, data.page * data.page_size).toLocaleString()} of {data.total.toLocaleString()}
                  </span>
                  <button className="btn" disabled={data.page <= 1} onClick={() => set({ page: data.page > 2 ? String(data.page - 1) : "" })}>
                    Previous
                  </button>
                  <button
                    className="btn"
                    disabled={data.page >= pages}
                    onPointerEnter={() => data.page < pages && prefetch(`/api/market?${goTo(data.page + 1)}`)}
                    onClick={() => {
                      set({ page: String(data.page + 1) });
                      window.scrollTo(0, 0);
                    }}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Texas files firms by county, the other states by city. A firm based in another state shows that state. */
function placeOf(c: { hq_city: string | null; hq_state?: string | null; county: string | null }, def: MarketDef): string {
  if (def.area === "county") return [c.hq_city, c.county ? areaName(def, c.county) : "Out of state"].filter(Boolean).join(", ");
  return [c.hq_city, c.hq_state !== def.state && c.hq_state].filter(Boolean).join(", ");
}

function MarketPicker({ value, sizes, onPick }: { value: MarketId; sizes: Data["markets"]; onPick: (m: MarketId) => void }) {
  return (
    <Popover
      trigger={
        <>
          Switch market
          <Icon name="down" size={12} />
        </>
      }
    >
      {(close) => (
        <div className="-m-1.5 w-64">
          {MARKET_IDS.map((m) => (
            <Option key={m} on={m === value} onClick={() => (onPick(m), close())}>
              <span>{marketDef(m).short}</span>
              <span className="muted">{sizes[m]?.toLocaleString() ?? "not loaded"}</span>
            </Option>
          ))}
        </div>
      )}
    </Popover>
  );
}

function Dash({ label }: { label: string }) {
  return (
    <span className="muted" title={label}>
      <span aria-hidden>—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

function JobLine({ job, lastImport }: { job?: Job; lastImport: string | null }) {
  const what = job && (JOB_LABEL[job.kind] ?? job.kind);
  if (job?.status === "running" || job?.status === "queued")
    return (
      <span className="inline-flex items-center gap-2" aria-live="polite">
        <span className="live h-2 w-2 rounded-full" style={{ background: "var(--accent)" }} />
        {what} {job.status === "running" ? "is running" : "is waiting to start"}
      </span>
    );
  if (job?.status === "failed") return <span style={{ color: "var(--bad)" }}>{what} failed: {job.last_error ?? "unknown error"}</span>;
  return <>Every current state license, grouped into companies.{lastImport ? ` Updated ${ago(lastImport)}.` : ""}</>;
}

function ManageMenu({ market, pppLoaded, stats: s, working, queue }: { market: MarketId; pppLoaded: boolean; stats: Stats; working: boolean; queue: (p: "import" | "websites" | "sizes", body: Record<string, unknown>, done: (d: Record<string, unknown>) => string) => Promise<void> }) {
  const [batch, setBatch] = useState(25);
  return (
    <Popover
      align="right"
      trigger={
        <>
          Update data
          <Icon name="down" size={12} />
        </>
      }
    >
      {(close) => (
        <div className="w-72 space-y-4">
          {working && <p className="muted">Another update is running. Wait for it to finish.</p>}
          <div>
            <p className="font-medium">Licenses</p>
            <p className="muted mb-2 text-xs">Free, a few minutes. Also records what changed.</p>
            <button className="btn" disabled={working} onClick={() => (close(), queue("import", { market }, () => "Import queued. It takes a few minutes and costs nothing."))}>
              {s.last_import ? "Refresh licenses" : "Import licenses"}
            </button>
          </div>
          <div>
            <p className="font-medium">Websites</p>
            <p className="muted mb-2 text-xs">One paid search for each company.</p>
            <div className="flex gap-2">
              <select className="input" aria-label="How many companies" value={batch} onChange={(e) => setBatch(Number(e.target.value))}>
                {[10, 25, 50, 100, 200].map((n) => (
                  <option key={n} value={n}>
                    {n}, up to ${(n * 0.008).toFixed(2)}
                  </option>
                ))}
              </select>
              <button
                className="btn"
                disabled={working || !s.companies}
                onClick={() => (close(), queue("websites", { limit: batch, market }, (d) => `Website search queued for ${batch} companies, at most $${Number(d.max_search_usd).toFixed(2)} in search fees.`))}
              >
                Find websites
              </button>
            </div>
          </div>
          <div>
            <p className="font-medium">Size estimates</p>
            <p className="muted mb-2 text-xs">{!pppLoaded ? "Free. Reads about 5 GB of SBA loan files, 20–30 minutes. Covers every market loaded so far." : "Free, under a minute."}</p>
            <button
              className="btn"
              disabled={working || !s.companies}
              onClick={() => (close(), queue("sizes", { download: !pppLoaded }, () => (!pppLoaded ? "PPP download queued. It takes 20–30 minutes." : "Size estimates queued. They take under a minute.")))}
            >
              {!pppLoaded ? "Load PPP loans" : "Recompute sizes"}
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}

/** One dashed pill per filter, filled in once it has a value. */
function FilterBar({ f, set, def, counties }: { f: Filters; set: (p: Partial<Filters>) => void; def: MarketDef; counties: Stats["counties"] }) {
  const revenue = f.revenue_min && f.revenue_max ? `$${f.revenue_min}M–$${f.revenue_max}M` : f.revenue_min ? `over $${f.revenue_min}M` : f.revenue_max ? `under $${f.revenue_max}M` : "";
  return (
    <>
      <Popover className="pill" on={!!f.county} trigger={<PillLabel name={def.area === "county" ? "County" : "City"} value={f.county && titleCase(f.county)} />}>
        {(close) => <AreaPicker area={def.area} counties={counties} value={f.county} onPick={(county) => (set({ county }), close())} />}
      </Popover>
      <Popover className="pill" on={!!revenue || !!f.size} trigger={<PillLabel name="Est. revenue" value={revenue || (f.size && "has an estimate")} />}>
        {(close) => <RevenuePicker f={f} onApply={(p) => (set(p), close())} />}
      </Popover>
      <Choice name="Sale signals" value={f.signals} options={{ "": "Any", strong: "Strong", some: "Some or strong" }} onPick={(signals) => set({ signals })} />
      <Choice name="Name type" value={f.kind} options={{ business: "Business name", sole: "Holder's own name", "": "Everyone" }} onPick={(kind) => set({ kind })} />
      <Choice name="Website" value={f.website} options={{ "": "Any", yes: "Confirmed", no: "None yet" }} onPick={(website) => set({ website })} />
      <Popover className="pill" on={!!f.formed_before} trigger={<PillLabel name={def.state === "TX" ? "Formed before" : "Licensed before"} value={f.formed_before} />}>
        {(close) => <YearPicker value={f.formed_before} onApply={(formed_before) => (set({ formed_before }), close())} />}
      </Popover>
    </>
  );
}

function PillLabel({ name, value }: { name: string; value?: string }) {
  return (
    <>
      {!value && <Icon name="plus" size={11} />}
      {name}
      {value && <span className="font-semibold">{value}</span>}
    </>
  );
}

function Choice({ name, value, options, onPick }: { name: string; value: string; options: Record<string, string>; onPick: (v: string) => void }) {
  return (
    <Popover className="pill" on={!!value} trigger={<PillLabel name={name} value={value ? options[value].toLowerCase() : ""} />}>
      {(close) => (
        <div className="-m-1.5 min-w-40">
          {Object.entries(options).map(([k, label]) => (
            <Option key={k} on={k === value} onClick={() => (onPick(k), close())}>
              {label}
            </Option>
          ))}
        </div>
      )}
    </Popover>
  );
}

function Option({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--hover)]" aria-pressed={on} onClick={onClick}>
      {children}
      {on && (
        <span className="ml-auto" style={{ color: "var(--accent)" }}>
          <Icon name="check" size={13} />
        </span>
      )}
    </button>
  );
}

function AreaPicker({ area, counties, value, onPick }: { area: MarketDef["area"]; counties: Stats["counties"]; value: string; onPick: (c: string) => void }) {
  const [q, setQ] = useState("");
  const shown = counties.filter((c) => c.county.includes(q.trim().toUpperCase()));
  return (
    <div className="w-60">
      <input autoFocus className="input mb-2 w-full" placeholder={`Find a ${area}`} aria-label={`Find a ${area}`} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && shown[0] && onPick(shown[0].county)} />
      <div className="-mx-1.5 max-h-64 overflow-y-auto">
        {value && (
          <Option on={false} onClick={() => onPick("")}>
            {area === "county" ? "All counties" : "All cities"}
          </Option>
        )}
        {shown.map((c) => (
          <Option key={c.county} on={c.county === value} onClick={() => onPick(c.county)}>
            <span className="flex-1">{titleCase(c.county)}</span>
            <span className="muted">{c.n.toLocaleString()}</span>
          </Option>
        ))}
        {shown.length === 0 && <p className="muted px-2 py-1.5">No {area} by that name.</p>}
      </div>
    </div>
  );
}

function RevenuePicker({ f, onApply }: { f: Filters; onApply: (p: Partial<Filters>) => void }) {
  const [min, setMin] = useState(f.revenue_min);
  const [max, setMax] = useState(f.revenue_max);
  const [only, setOnly] = useState(!!f.size);
  const clean = (v: string) => v.replace(/[^\d.]/g, "").slice(0, 6);
  return (
    <form
      className="w-60 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onApply({ revenue_min: min, revenue_max: max, size: only ? "any" : "" });
      }}
    >
      <div className="flex items-center gap-2">
        <input autoFocus className="input w-20" inputMode="decimal" placeholder="Min" aria-label="Minimum estimated revenue in millions" value={min} onChange={(e) => setMin(clean(e.target.value))} />
        <span className="muted">to</span>
        <input className="input w-20" inputMode="decimal" placeholder="Max" aria-label="Maximum estimated revenue in millions" value={max} onChange={(e) => setMax(clean(e.target.value))} />
        <span className="muted">$M</span>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
        Only companies with an estimate
      </label>
      <button className="btn btn-primary w-full">Apply</button>
    </form>
  );
}

function YearPicker({ value, onApply }: { value: string; onApply: (v: string) => void }) {
  const [year, setYear] = useState(value);
  return (
    <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), onApply(/^(1[89]|20)\d\d$/.test(year) ? year : ""))}>
      <input autoFocus className="input w-24" inputMode="numeric" placeholder="2000" aria-label="Formed before year" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, "").slice(0, 4))} />
      <button className="btn btn-primary">Apply</button>
    </form>
  );
}

function Views({ views, current, onPick, onError }: { views: View[]; current: string; onPick: (q: string) => void; onError: (m: string) => void }) {
  const [name, setName] = useState("");
  const active = views.find((v) => v.query === current);
  async function change(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      onError((e as Error).message);
    }
    invalidate("/api/market");
  }
  return (
    <Popover
      align="right"
      trigger={
        <>
          {active ? active.name : "Saved views"}
          <Icon name="down" size={12} />
        </>
      }
    >
      {(close) => (
        <div className="w-60">
          <div className="-mx-1.5 max-h-60 overflow-y-auto">
            {views.length === 0 && <p className="muted px-2 pb-2">Save a filter to reach it again in one click. Your team sees it too.</p>}
            {views.map((v) => (
              <div key={v.id} className="flex items-center">
                <Option on={v === active} onClick={() => (onPick(v.query), close())}>
                  <span className="truncate">{v.name}</span>
                </Option>
                <button className="icon-btn shrink-0" aria-label={`Delete view ${v.name}`} onClick={() => change(() => send("DELETE", `/api/market/views/${v.id}`))}>
                  <Icon name="x" size={12} />
                </button>
              </div>
            ))}
          </div>
          {!active && (
            <form
              className="rule mt-2 flex gap-2 border-t pt-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                close();
                setName("");
                change(() => send("POST", "/api/market/views", { name, query: current }));
              }}
            >
              <input className="input min-w-0 flex-1" placeholder="Name this view" aria-label="Name this view" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
              <button className="btn" disabled={!name.trim()}>
                Save
              </button>
            </form>
          )}
        </div>
      )}
    </Popover>
  );
}

function Changes({ market, def, onError }: { market: MarketId; def: MarketDef; onError: (m: string) => void }) {
  const { data, error } = useApi<{ changes: Change[] }>(`/api/market/changes?market=${market}`);
  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton />;
  if (!data.changes.length)
    return (
      <Empty icon="note" title="No changes recorded yet">
        Each license refresh is compared with the one before. New firms, lapsed licenses, and licenses that move to another company show up here.
      </Empty>
    );
  return (
    <div className="relative overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>Company</th>
            <th>What changed</th>
            <th>{def.area === "county" ? "County" : "City"}</th>
            <th>Found</th>
            <th>
              <span className="sr-only">Pipeline</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.changes.map((c) => (
            <tr key={c.id}>
              <td className="min-w-[170px]">
                <Link href={`/companies/${c.company_id}`} prefetch={false} className="font-medium" style={{ color: "var(--ink)" }}>
                  {c.display_name}
                </Link>
              </td>
              <td className="min-w-[220px]">{describeEvent(c.kind, c.data)}</td>
              <td className="muted">{def.area === "city" ? c.hq_city : c.county ? titleCase(c.county) : "Out of state"}</td>
              <td className="muted whitespace-nowrap">{ago(c.detected_at)}</td>
              <td className="text-right">
                <SaveButton companyId={c.company_id} name={c.display_name} saved={c.saved} onError={onError} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Coverage({ s, def, onCounty }: { s: Stats; def: MarketDef; onCounty: (c: string) => void }) {
  const businesses = s.companies - s.sole_proprietors;
  const top = s.counties.slice(0, 15);
  const facts: Array<[string, string]> = [
    [s.companies.toLocaleString(), `companies, from ${s.licenses.toLocaleString()} licenses`],
    [businesses.toLocaleString(), "use a business name rather than the license holder's own"],
    ...(def.state === "TX" ? ([[pct(s.with_registry, businesses), "of those are matched to the state's business registry"]] as Array<[string, string]>) : []),
    [pct(s.with_phone, s.companies), "have a phone number on file"],
    [s.multi_license.toLocaleString(), "hold more than one license"],
    [s.with_ppp.toLocaleString(), "have a size estimate from their own PPP loan"],
    [`${s.with_website.toLocaleString()} of ${s.website_checked.toLocaleString()}`, "checked so far have a confirmed website"],
  ];
  return (
    <div className="grid gap-x-16 gap-y-10 lg:grid-cols-2">
      <section>
        <h2 className="mb-2">What the data covers</h2>
        <dl>
          {facts.map(([n, label]) => (
            <div key={label} className="rule flex items-baseline gap-4 border-b py-2.5">
              <dt className="muted order-2 text-[13px]">{label}</dt>
              <dd className="w-28 shrink-0 text-lg font-semibold">{n}</dd>
            </div>
          ))}
        </dl>
        <p className="muted mt-4 text-[13px]">{def.limits}</p>
        {s.size_model && (
          <p className="muted mt-4 text-[13px]">
            We also tested whether license count, age and entity type can predict size. The model put {pct(s.size_model.within_50, 1)} of {s.size_model.n_test} test companies within ±50%, against {pct(s.size_model.baseline_within_50, 1)} for
            guessing the middle value. {s.size_model.passed ? "It passed the 70% bar, so its estimates are shown." : "It missed the 70% bar, so its estimates are not shown."}
          </p>
        )}
      </section>
      <section>
        <h2 className="mb-2">Companies by {def.area}</h2>
        <ul className="space-y-0.5 text-[13px]">
          {top.map((c) => (
            <li key={c.county}>
              <button className="grid w-full grid-cols-[110px_1fr_48px] items-center gap-3 rounded-md px-1.5 py-1 text-left hover:bg-[var(--hover)]" onClick={() => onCounty(c.county)} title={`Show companies in ${areaName(def, c.county)}`}>
                <span className="truncate">{titleCase(c.county)}</span>
                <span className="block h-2 rounded-r" style={{ width: `${(c.n / top[0].n) * 100}%`, background: "var(--accent)" }} />
                <span className="muted text-right">{c.n.toLocaleString()}</span>
              </button>
            </li>
          ))}
        </ul>
        {s.counties.length > top.length && <p className="muted mt-2 px-1.5 text-xs">The largest {top.length} of {s.counties.length} {def.area === "county" ? "counties" : "cities"}.</p>}
      </section>
    </div>
  );
}
