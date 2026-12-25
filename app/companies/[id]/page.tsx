"use client";
import Link from "next/link";
import { use, useMemo, useState } from "react";
import type { Stage } from "@/lib/pipeline-stages";
import type { CompanyFact, FinancialFact, MissingItem, ResultGroup, ScorePart } from "@/lib/types";
import { invalidate, prefetch, send, useApi } from "../../api-client";
import { describeEvent, holderName } from "@/lib/events";
import { isMarket, marketDef, TRADES } from "@/lib/market/markets";
import { FactList, FinancialList, PageList, type PageRef } from "../../evidence";
import { Icon } from "../../icons";
import type { LinkedCompany, SimilarCompany } from "@/lib/db/related";
import type { OutreachRow } from "@/lib/outreach";
import type { Me } from "../../shell";
import { Outreach, OutreachItem } from "./outreach";
import {
  ago, dueLabel, Empty, ErrorNote, fmtDate, fmtPhone, GroupBadge, money, OwnerSelect, PageHeader, ScoreBreakdown, SignalBadge, Skeleton, SourceLink, StageSelect, titleCase, toggleSaved, updatePipeline,
  type PipelineChange, type PipelineItem, type SaleSignals, type TeamMember,
} from "../../ui";

interface CompanyData {
  company: {
    id: string;
    display_name: string;
    primary_domain: string | null;
    website_url: string | null;
    website_checked_at: string | null;
    website_basis: string | null;
    hq_city: string | null;
    hq_state: string | null;
    county: string | null;
    address: string | null;
    zip: string | null;
    formed_on: string | null;
    entity_type: string | null;
    naics: string | null;
    phone: string | null;
    markets: Array<{ market: string; active: boolean; licenses: string[]; classes: string[]; holders: string[]; since: string | null; expires: string | null }>;
    first_seen_at: string;
  };
  size: { method: "ppp" | "model"; confidence: string; revenue_low: number; revenue_high: number; employees: number | null; basis_year: number | null; detail: SizeDetail } | null;
  signals: SaleSignals | null;
  shortlist: { stage: Stage; owner_id: string | null; added_at: string; next_step: string | null; due_on: string | null } | null;
  contacts: Contact[];
  lists: Array<{ id: string; name: string; website: string | null }>;
  runs: Array<{ run_id: string; thesis_text: string; created_at: string; status: string; result_group: ResultGroup | null; score: number | null; score_parts: ScorePart[] | null; missing: MissingItem[] | null; group_reason: string | null }>;
  snapshots: Array<PageRef & { run_id: string | null }>;
  events: Array<{ id: string; kind: string; detected_at: string; data: Record<string, unknown> }>;
  outreach: OutreachRow[];
  notes: Array<{ id: string; body: string; created_at: string; user_id: string; name: string; email: string }>;
  facts: CompanyFact[];
  financial: FinancialFact[];
}
type Contact = { id: string; name: string; title: string | null; email: string | null; phone: string | null };
type SizeDetail = {
  formula: string;
  loan?: { number: string; approved: string; draw: string; borrower: string; address: string; naics: string };
  other_loans?: number;
  flags?: string[];
  cross_check?: string | null;
  check?: string;
  caution: string;
  benchmark: { source: string; source_url: string };
};
const ENTITY: Record<string, string> = { CL: "LLC", CT: "Corporation", PL: "Limited partnership", CP: "Professional corporation", CF: "Foreign corporation", CI: "Foreign LLC", PF: "Foreign LP" };

export default function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const url = `/api/companies/${encodeURIComponent(id)}`;
  const { data, error: loadError, status } = useApi<CompanyData>(url);
  const { data: pipeline } = useApi<{ items: PipelineItem[]; team: TeamMember[] }>("/api/shortlist");
  const { data: me } = useApi<{ user: Me }>("/api/me");
  const [error, setError] = useState<string | null>(null);
  const pages = useMemo(() => new Map((data?.snapshots ?? []).map((p) => [p.id, p as PageRef])), [data]);

  if (!data)
    return status === 404 ? (
      <Empty icon="search" title="Company not found">
        <Link href="/market">Browse the Market</Link>
      </Empty>
    ) : loadError ? (
      <ErrorNote>{loadError}</ErrorNote>
    ) : (
      <Skeleton rows={8} />
    );

  const { company: c, size, shortlist: saved, runs } = data;
  const latest = runs.find((r) => r.status === "done");
  const listed = data.lists.find((l) => l.website)?.website;
  const place = [c.hq_city, c.county ? `${titleCase(c.county)} County` : null, c.hq_state].filter(Boolean).join(", ");
  const attempt = (p: Promise<unknown>) => (setError(null), p.catch((e: Error) => setError(e.message)));

  return (
    <div>
      <PageHeader
        title={c.display_name}
        sub={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {latest?.result_group && <GroupBadge group={latest.result_group} />}
            {c.website_url && <SourceLink href={c.website_url}>{c.primary_domain ?? c.website_url}</SourceLink>}
            {place && <span>{place}</span>}
          </span>
        }
      >
        <button className="btn btn-ghost" onClick={() => window.print()} title="Print, or save as a PDF">
          Print brief
        </button>
        {saved ? (
          <>
            <StageSelect label="Pipeline stage" value={saved.stage} onChange={(stage) => attempt(updatePipeline(id, { stage }))} />
            {pipeline && <OwnerSelect label="Owner" value={saved.owner_id} team={pipeline.team} onChange={(owner_id) => attempt(updatePipeline(id, { owner_id }))} />}
            <button className="btn btn-ghost" onClick={() => attempt(toggleSaved(id, true))}>
              Remove
            </button>
          </>
        ) : (
          <button className="btn btn-primary" onClick={() => attempt(toggleSaved(id, false))}>
            <Icon name="star" size={14} />
            Add to pipeline
          </button>
        )}
      </PageHeader>
      {error && (
        <div className="mb-4">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}

      <div className="grid items-start gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-10">
          {latest && (
            <Section title="Score" aside={<Link href={`/runs/${latest.run_id}`}>From {fmtDate(latest.created_at)}</Link>}>
              <div className="flex flex-col gap-6 sm:flex-row sm:gap-10">
                <div className="shrink-0">
                  <span className="text-4xl font-semibold tracking-tight">{latest.score}</span>
                  <span className="muted"> / 100</span>
                  <p className="muted mt-1 max-w-40 text-xs">{latest.group_reason}</p>
                </div>
                <div className="flex-1">
                  <ScoreBreakdown parts={latest.score_parts ?? []} />
                </div>
              </div>
            </Section>
          )}

          {data.signals && <SignalSection s={data.signals} />}
          <Linked id={id} />

          <Section title="Details">
            <dl className="grid gap-x-8 text-[13px] sm:grid-cols-2">
              <Detail label="Address" value={(c.address || c.zip) && [c.address && titleCase(c.address), c.hq_city, c.zip].filter(Boolean).join(", ")} />
              <Detail label="Entity" value={c.entity_type && (ENTITY[c.entity_type] ?? c.entity_type)} />
              <Detail label="Formed" value={c.formed_on && fmtDate(c.formed_on)} />
              <Detail label="Industry code" value={c.naics && `NAICS ${c.naics}`} />
              <Detail label="Phone" value={c.phone && <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}>{fmtPhone(c.phone)}</a>} />
              {c.markets.map((m) => (
                <Detail
                  key={m.market}
                  label={c.markets.length > 1 && isMarket(m.market) ? `${TRADES[marketDef(m.market).trade].label} license` : "Licenses"}
                  value={
                    m.licenses.length
                      ? [`${m.licenses.join(", ")}${m.classes.length ? ` (class ${m.classes.join("/")})` : ""}`, m.since && `since ${fmtDate(m.since)}`, !m.active && "no longer current"].filter(Boolean).join(", ")
                      : null
                  }
                />
              ))}
              <Detail label="License holders" value={[...new Set(c.markets.flatMap((m) => m.holders))].map(holderName).join(", ")} />
              <Detail label="Website check" value={c.website_basis ?? (c.website_checked_at ? "No matching website found" : null)} />
              {!c.primary_domain && <Detail label="Listed website" value={listed && <span title="From your list. A run checks that it belongs to this company.">{listed.replace(/^https?:\/\//, "")}, not checked yet</span>} />}
              <Detail
                label="Lists"
                value={
                  data.lists.length > 0 &&
                  data.lists.map((l, n) => (
                    <span key={l.id}>
                      {n > 0 && ", "}
                      <Link href={`/lists/${l.id}`}>{l.name}</Link>
                    </span>
                  ))
                }
              />
              <Detail label="First seen" value={fmtDate(c.first_seen_at)} />
            </dl>
          </Section>

          {size && size.confidence !== "low confidence" && <SizeSection size={size} />}

          {latest ? (
            <>
              {!!latest.missing?.length && (
                <Section title="Before a first call">
                  <ul className="space-y-1.5 text-[13px]">
                    {latest.missing.map((m) => (
                      <li key={m.part}>{m.text}</li>
                    ))}
                  </ul>
                </Section>
              )}
              <Section title="Financial figures">
                <FinancialList items={data.financial} pages={pages} />
              </Section>
              <Section title="Company facts">
                <FactList items={data.facts} pages={pages} />
              </Section>
              <Section title="Pages read">
                <PageList pages={data.snapshots} />
              </Section>
            </>
          ) : (
            <Section title="Evidence">
              <p className="muted text-[13px]">
                No run has checked this company yet.{" "}
                {c.markets.length > 0 ? (
                  <>
                    <Link href={`/?market=${encodeURIComponent(new URLSearchParams({ q: c.display_name, market: c.markets[0].market }).toString())}`}>Start a run for it</Link> to read its website and look for figures.
                  </>
                ) : data.lists[0] ? (
                  <>
                    <Link href={`/?list=${encodeURIComponent(data.lists[0].id)}`}>Check its list</Link> to read the companies&apos; websites and look for figures.
                  </>
                ) : null}
              </p>
            </Section>
          )}
        </div>

        <aside className="lg:sticky lg:top-8 print:hidden">
          {saved && <NextStepForm key={`${saved.next_step}|${saved.due_on}`} step={saved.next_step} due={saved.due_on} save={(p) => attempt(updatePipeline(id, p))} />}
          <Contacts companyId={id} contacts={data.contacts} onError={setError} />
          <Outreach
            company={c}
            contacts={data.contacts}
            outreach={data.outreach}
            sender={me?.user.name || me?.user.email || ""}
          />
          <h2 className="mb-3">Notes and history</h2>
          <NoteForm companyId={id} onError={setError} />
          <Timeline data={data} me={me?.user} onError={setError} onDelete={(noteId) => attempt(send("DELETE", `/api/notes/${noteId}`).then(() => invalidate(url, "/api/shortlist")))} />
        </aside>
      </div>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="rule mb-3 flex items-baseline justify-between gap-4 border-b pb-2">
        <h2>{title}</h2>
        {aside && <span className="text-[13px]">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  if (!value) return null;
  return (
    <div className="grid grid-cols-[104px_1fr] gap-3 py-1.5">
      <dt className="muted">{label}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  );
}

function SignalSection({ s }: { s: SaleSignals }) {
  return (
    <Section title="Sale signals" aside={<SignalBadge tier={s.tier} caution={s.caution} />}>
      {s.caution && <p className="mb-3 text-[13px]">{s.caution}.</p>}
      <ul className="space-y-1.5 text-[13px]">
        {s.signals.map((x) => (
          <li key={x.key} className="flex gap-4">
            <span className="flex-1">{x.text}</span>
            <span className="muted">+{x.points}</span>
          </li>
        ))}
      </ul>
      <p className="muted mt-3 text-xs">
        {s.signals.length > 0 && `${s.score} points; 25 counts as some and 45 as strong. `}Signs from public records that an owner may be open to a sale. They do not mean the company is for sale. In tests, older firms did change hands somewhat more often, but the total score did little better than chance. Treat it as a reason to look closer.
      </p>
    </Section>
  );
}

/** Firms that may have the same owner, and firms like this one. */
function Linked({ id }: { id: string }) {
  const { data } = useApi<{ linked: LinkedCompany[]; similar: SimilarCompany[] }>(`/api/companies/${encodeURIComponent(id)}/related`);
  if (!data) return null;
  const link = (c: { id: string; display_name: string }) => (
    <Link href={`/companies/${c.id}`} className="font-medium" onPointerEnter={() => prefetch(`/api/companies/${encodeURIComponent(c.id)}`)}>
      {c.display_name}
    </Link>
  );
  return (
    <>
      {data.linked.length > 0 && (
        <Section title="May have the same owner">
          <ul className="space-y-2 text-[13px]">
            {data.linked.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline gap-x-4">
                <span className="min-w-0 flex-1 basis-56">{link(c)}</span>
                <span className="muted">{c.reasons.map((r) => (r.startsWith("Same ") ? r : `${holderName(r)} on both`)).join(", ")}</span>
              </li>
            ))}
          </ul>
          <p className="muted mt-3 text-xs">These share a detail in the public records. Two people can have the same name, so check before relying on it.</p>
        </Section>
      )}
      {data.similar.length > 0 && (
        <div className="print:hidden">
          <Section title="Similar companies">
            <ul className="space-y-2 text-[13px]">
              {data.similar.map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline gap-x-4">
                  <span className="min-w-0 flex-1 basis-56">{link(c)}</span>
                  <span className="muted">
                    {[c.started && `since ${c.started}`, c.revenue_low && c.revenue_high && `est. ${money(c.revenue_low)}–${money(c.revenue_high)}`].filter(Boolean).join(", ")}
                  </span>
                </li>
              ))}
            </ul>
            <p className="muted mt-3 text-xs">Same trade and area, closest in age, licenses and estimated size.</p>
          </Section>
        </div>
      )}
    </>
  );
}

function SizeSection({ size }: { size: NonNullable<CompanyData["size"]> }) {
  const d = size.detail;
  return (
    <Section title="Estimated size" aside={<span className="muted">An estimate, not a reported figure</span>}>
      <p>
        <span className="text-2xl font-semibold tracking-tight">
          {money(size.revenue_low)}–{money(size.revenue_high)}
        </span>
        <span className="muted"> revenue{size.employees ? `, ${size.employees} jobs reported` : ""}</span>
      </p>
      <p className="mt-2 text-[13px]">{d.caution}</p>
      <details className="mt-2 text-[13px]">
        <summary className="cursor-pointer" style={{ color: "var(--accent)" }}>
          How this was worked out
        </summary>
        <div className="muted mt-2 space-y-1.5">
          <p>{d.formula}.</p>
          {d.loan && (
            <p>
              SBA loan {d.loan.number}, {d.loan.draw} draw, approved {d.loan.approved}, to {d.loan.borrower} ({d.loan.address}), NAICS {d.loan.naics}
              {d.other_loans ? `, plus ${d.other_loans} more on file` : ""}.
            </p>
          )}
          {d.cross_check && <p>Check: {d.cross_check}.</p>}
          {d.check && <p>Model check: {d.check}.</p>}
          {!!d.flags?.length && <p>Note: {d.flags.join("; ")}.</p>}
          <p>
            <SourceLink href={d.benchmark.source_url}>Industry ratios: {d.benchmark.source}</SourceLink>
          </p>
        </div>
      </details>
    </Section>
  );
}

function NextStepForm({ step, due, save }: { step: string | null; due: string | null; save: (p: PipelineChange) => void }) {
  const [text, setText] = useState(step ?? "");
  const [day, setDay] = useState(due ?? "");
  const changed = text.trim() !== (step ?? "") || day !== (due ?? "");
  const when = due ? dueLabel(due) : null;
  return (
    <form
      className="mb-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) save({ next_step: text.trim() || null, due_on: day || null });
      }}
    >
      <h2 className="mb-3 flex items-baseline justify-between gap-3">
        Next step
        {when && (
          <span className="text-xs font-normal" style={{ color: when.late ? "var(--warn)" : "var(--muted)" }}>
            {when.text}
          </span>
        )}
      </h2>
      <div className="flex gap-2">
        <input className="input min-w-0 flex-1" aria-label="Next step" placeholder="Call the owner" maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
        <input className="input w-36" type="date" aria-label="Due on" value={day} onChange={(e) => setDay(e.target.value)} />
      </div>
      <div className="mt-2 flex gap-2">
        {changed && <button className="btn btn-primary">Save</button>}
        {!changed && (step || due) && (
          <button type="button" className="btn" onClick={() => save({ next_step: null, due_on: null })}>
            Done
          </button>
        )}
      </div>
    </form>
  );
}

/** People the team has found to talk to. Legolas never guesses these. */
function Contacts({ companyId, contacts, onError }: { companyId: string; contacts: Contact[]; onError: (m: string | null) => void }) {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = `/api/companies/${encodeURIComponent(companyId)}`;
  async function change(p: Promise<unknown>) {
    onError(null);
    setBusy(true);
    try {
      await p;
      setAdding(false);
      invalidate(url);
    } catch (e) {
      onError((e as Error).message);
    }
    setBusy(false);
  }
  return (
    <section className="mb-8 text-[13px]">
      <h2 className="mb-3 flex items-baseline justify-between gap-3">
        Contacts
        {!adding && (
          <button className="text-[13px] font-normal hover:underline" style={{ color: "var(--accent)" }} onClick={() => setAdding(true)}>
            Add
          </button>
        )}
      </h2>
      <ul className="space-y-3">
        {contacts.map((c) => (
          <li key={c.id} className="flex items-start gap-2">
            <div className="min-w-0 flex-1 break-words">
              <span className="font-medium">{c.name}</span>
              {c.title && <span className="muted"> {c.title}</span>}
              {c.email && (
                <div>
                  <a href={`mailto:${encodeURIComponent(c.email).replace("%40", "@")}`}>{c.email}</a>
                </div>
              )}
              {c.phone && (
                <div>
                  <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}>{fmtPhone(c.phone)}</a>
                </div>
              )}
            </div>
            <button className="icon-btn" aria-label={`Delete ${c.name}`} disabled={busy} onClick={() => change(send("DELETE", `/api/contacts/${c.id}`))}>
              <Icon name="x" size={13} />
            </button>
          </li>
        ))}
      </ul>
      {!contacts.length && !adding && <p className="muted">Nobody yet.</p>}
      {adding && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void change(send("POST", `${url}/contacts`, Object.fromEntries(new FormData(e.currentTarget))));
          }}
        >
          <input className="input w-full" name="name" aria-label="Name" placeholder="Name" required maxLength={200} autoFocus />
          <input className="input w-full" name="title" aria-label="Role" placeholder="Role, such as owner" maxLength={200} />
          <input className="input w-full" name="email" type="email" aria-label="Email" placeholder="Email" maxLength={200} />
          <input className="input w-full" name="phone" type="tel" aria-label="Phone" placeholder="Phone" maxLength={200} />
          <div className="flex gap-2">
            <button className="btn btn-primary" disabled={busy}>
              Save contact
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function NoteForm({ companyId, onError }: { companyId: string; onError: (m: string | null) => void }) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!body.trim() || busy) return;
    setBusy(true);
    onError(null);
    try {
      await send("POST", `/api/companies/${encodeURIComponent(companyId)}/notes`, { body });
      setBody("");
      invalidate(`/api/companies/${encodeURIComponent(companyId)}`, "/api/shortlist");
    } catch (e) {
      onError((e as Error).message);
    }
    setBusy(false);
  }
  return (
    <form className="mb-6" onSubmit={(e) => (e.preventDefault(), save())}>
      <textarea
        className="input block min-h-[72px] w-full resize-y"
        placeholder="Add a note for your team"
        aria-label="Add a note for your team"
        maxLength={4000}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && save()}
      />
      {body.trim() && (
        <button className="btn btn-primary mt-2" disabled={busy}>
          {busy ? "Saving…" : "Save note"}
        </button>
      )}
    </form>
  );
}

/** Notes, public-record changes and runs in one list, newest first. */
function Timeline({ data, me, onError, onDelete }: { data: CompanyData; me?: Me; onError: (m: string) => void; onDelete: (id: string) => void }) {
  const items = [
    ...data.notes.map((n) => ({ key: n.id, at: n.created_at, note: n, title: n.name || n.email, body: n.body as React.ReactNode })),
    ...data.outreach.map((o) => ({
      key: o.id,
      at: o.sent_at,
      note: null,
      title: `${o.channel === "email" ? "Email" : "Letter"} to ${o.to_name ?? "the owner"}`,
      body: <OutreachItem companyId={data.company.id} item={o} onError={onError} />,
    })),
    ...data.events.map((e) => ({ key: e.id, at: e.detected_at, note: null, title: describeEvent(e.kind, e.data), body: "State license records" as React.ReactNode })),
    ...data.runs.map((r) => ({
      key: r.run_id,
      at: r.created_at,
      note: null,
      title: r.status === "done" ? `Scored ${r.score} of 100` : r.status === "pending" ? "Waiting to be checked" : "Not checked",
      body: (
        <Link href={`/runs/${r.run_id}`} onPointerEnter={() => prefetch(`/api/runs/${r.run_id}`)}>
          {r.thesis_text}
        </Link>
      ),
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  items.push({ key: "first", at: data.company.first_seen_at, note: null, title: "First seen", body: null });
  return (
    <ol className="text-[13px]">
      {items.map((i, n) => (
        <li key={i.key} className="group relative pb-5 pl-5 last:pb-0">
          {n < items.length - 1 && <span className="absolute bottom-0 left-[3px] top-3 w-px" style={{ background: "var(--rule)" }} />}
          <span className="absolute left-0 top-[7px] h-[7px] w-[7px] rounded-full" style={{ background: i.note ? "var(--accent)" : "var(--rule-strong)" }} />
          <div className="flex items-baseline gap-2">
            <span className="font-medium">{i.title}</span>
            <time className="muted ml-auto shrink-0 text-xs" dateTime={i.at} title={new Date(i.at).toLocaleString()}>
              {ago(i.at)}
            </time>
          </div>
          {i.body && <div className={i.note ? "mt-0.5 whitespace-pre-wrap break-words" : "muted mt-0.5 break-words text-xs"}>{i.body}</div>}
          {i.note && me && (me.id === i.note.user_id || me.role === "admin") && (
            <button className="muted mt-1 text-xs hover:underline" onClick={() => onDelete(i.key)}>
              Delete
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}
