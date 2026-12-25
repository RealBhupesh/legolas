"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { PushResult } from "@/lib/crm/hubspot";
import { STAGE_LABEL, STAGES, type Stage } from "@/lib/pipeline-stages";
import { invalidate, prefetch, send, useApi } from "../api-client";
import { Icon } from "../icons";
import { dueLabel, Empty, ErrorNote, fmtDate, GroupBadge, money, OwnerSelect, PageHeader, SaveButton, SignalBadge, Skeleton, StageSelect, titleCase, updatePipeline, type PipelineChange, type PipelineItem, type TeamMember } from "../ui";

export default function PipelinePage() {
  const { data, error: loadError } = useApi<{ items: PipelineItem[]; team: TeamMember[]; crm: Crm }>("/api/shortlist");
  useApi("/api/shortlist", { pollMs: data?.crm.working ? 3000 : null });
  const [view, setView] = useState<"board" | "table">("board");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (localStorage.getItem("pipeline-view") === "table") setView("table");
  }, []);

  if (!data) return loadError ? <ErrorNote>{loadError}</ErrorNote> : <Skeleton rows={8} />;
  const { items, team, crm } = data;
  const due = items.filter((i) => i.stage !== "passed" && i.due_on && dueLabel(i.due_on).late).length;
  const open = items.filter((i) => i.stage !== "passed").length;
  const change = (id: string, c: PipelineChange) => {
    setError(null);
    updatePipeline(id, c).catch((e: Error) => setError(e.message));
  };

  return (
    <div>
      <PageHeader title="Pipeline" sub={items.length ? `${open} active, ${items.length - open} passed${due ? `, ${due} due` : ""}` : undefined}>
        {items.length > 0 && (
          <>
            <div className="flex rounded-lg p-0.5" style={{ background: "var(--off-bg)" }} role="group" aria-label="Layout">
              {(["board", "table"] as const).map((v) => (
                <button
                  key={v}
                  aria-pressed={view === v}
                  className="rounded-md px-3 py-1 text-[13px] font-medium"
                  style={view === v ? { background: "var(--panel)", boxShadow: "var(--shadow)" } : { color: "var(--muted)" }}
                  onClick={() => {
                    setView(v);
                    localStorage.setItem("pipeline-view", v);
                  }}
                >
                  {v === "board" ? "Board" : "Table"}
                </button>
              ))}
            </div>
            {crm.configured && (
              <button
                className="btn"
                disabled={crm.working || open === 0}
                title="Adds companies and contacts that HubSpot does not have yet. Nothing already there is changed."
                onClick={() => {
                  setError(null);
                  send("POST", "/api/crm/push")
                    .catch((e: Error) => setError(e.message))
                    .finally(() => invalidate("/api/shortlist"));
                }}
              >
                {crm.working ? "Sending to HubSpot…" : "Send to HubSpot"}
              </button>
            )}
            <a className="btn" href="/api/shortlist/export.csv">
              <Icon name="download" size={14} />
              Export
            </a>
          </>
        )}
      </PageHeader>
      {(error || loadError) && (
        <div className="mb-4">
          <ErrorNote>{error ?? loadError}</ErrorNote>
        </div>
      )}
      {crm.configured && !crm.working && (crm.last || crm.error) && <CrmResult crm={crm} />}
      {items.length === 0 ? (
        <Empty icon="star" title="Nothing here yet">
          Star a company in a run or on the <Link href="/market">Market</Link>, or <Link href="/lists">bring in your own list</Link>.
        </Empty>
      ) : view === "board" ? (
        <Board items={items} team={team} change={change} />
      ) : (
        <div className="relative overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Stage</th>
                <th>Owner</th>
                <th>Next step</th>
                <th>Result</th>
                <th>Est. revenue</th>
                <th>Sale signals</th>
                <th>Added</th>
                <th>
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.company_id}>
                  <td className="min-w-[200px]">
                    <CompanyLink i={i} />
                    <div className="muted text-xs">{place(i)}</div>
                  </td>
                  <td>
                    <StageSelect label={`Stage for ${i.display_name}`} value={i.stage} onChange={(stage) => change(i.company_id, { stage })} />
                  </td>
                  <td>
                    <OwnerSelect label={`Owner of ${i.display_name}`} value={i.owner_id} team={team} onChange={(owner_id) => change(i.company_id, { owner_id })} />
                  </td>
                  <td className="min-w-[140px]">
                    <NextStep i={i} />
                    {!i.next_step && !i.due_on && <span className="muted">—</span>}
                  </td>
                  <td className="whitespace-nowrap">
                    {i.result_group ? (
                      <Link href={`/runs/${i.run_id}`} title={i.thesis_text ?? undefined} className="inline-flex items-center gap-2" style={{ color: "var(--ink)" }}>
                        {i.score} <GroupBadge group={i.result_group} />
                      </Link>
                    ) : (
                      <span className="muted">Not checked</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap">{estimate(i) ?? <span className="muted">—</span>}</td>
                  <td>{i.signal_tier || i.signal_caution ? <SignalBadge tier={i.signal_tier} caution={i.signal_caution} /> : <span className="muted">—</span>}</td>
                  <td className="muted whitespace-nowrap">{fmtDate(i.added_at)}</td>
                  <td className="text-right">
                    <SaveButton companyId={i.company_id} name={i.display_name} saved onError={setError} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface Crm {
  configured: boolean;
  working: boolean;
  last: PushResult | null;
  error: string | null;
}
function CrmResult({ crm: { last, error } }: { crm: Crm }) {
  if (error || !last) return <p className="mb-4 text-[13px]" style={{ color: "var(--bad)" }}>Sending to HubSpot failed: {error}</p>;
  const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  const added = [last.companies_added && n(last.companies_added, "company", "companies"), last.contacts_added && n(last.contacts_added, "contact", "contacts")].filter(Boolean).join(" and ");
  const found = last.companies_found + last.contacts_found;
  return (
    <p className="muted mb-4 text-[13px]">
      Sent to HubSpot {fmtDate(last.at)}: {added ? `${added} added` : "nothing new to add"}
      {found > 0 && `, ${found} already there`}.{" "}
      {last.error && <span style={{ color: "var(--bad)" }}>{last.failed > 1 ? `${last.failed} companies failed. ` : ""}{last.error}</span>}
    </p>
  );
}

function NextStep({ i }: { i: PipelineItem }) {
  if (!i.next_step && !i.due_on) return null;
  const due = i.due_on && i.stage !== "passed" ? dueLabel(i.due_on) : null;
  return (
    <div className="text-xs">
      {i.next_step && <div className="break-words">{i.next_step}</div>}
      {due && <div style={{ color: due.late ? "var(--warn)" : "var(--muted)" }}>{due.text}</div>}
    </div>
  );
}

const place = (i: PipelineItem) => [i.hq_city, i.county ? `${titleCase(i.county)} County` : i.hq_state].filter(Boolean).join(", ") || i.primary_domain || "Location unknown";
const estimate = (i: PipelineItem) => (i.revenue_low != null && i.revenue_high != null ? `${money(i.revenue_low)}–${money(i.revenue_high)}` : null);

function CompanyLink({ i }: { i: PipelineItem }) {
  return (
    <Link href={`/companies/${i.company_id}`} draggable={false} className="font-medium" style={{ color: "var(--ink)" }} onPointerEnter={() => prefetch(`/api/companies/${i.company_id}`)}>
      {i.display_name}
    </Link>
  );
}

/** Drag a card between columns, or use its stage menu from the keyboard or a phone. */
function Board({ items, team, change }: { items: PipelineItem[]; team: TeamMember[]; change: (id: string, c: PipelineChange) => void }) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  return (
    <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 sm:mx-0 sm:px-0">
      {STAGES.map((stage) => {
        const cards = items.filter((i) => i.stage === stage);
        return (
          <section
            key={stage}
            aria-label={STAGE_LABEL[stage]}
            className="min-h-[50vh] w-64 shrink-0 rounded-xl p-2 transition-colors xl:w-auto xl:min-w-0 xl:flex-1"
            style={{ background: over === stage ? "var(--accent-bg)" : "var(--side)" }}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              setOver(stage);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              if (dragging && !cards.some((c) => c.company_id === dragging)) change(dragging, { stage });
            }}
          >
            <h2 className="flex items-baseline gap-2 px-1.5 pb-2 pt-1 text-[13px]">
              {STAGE_LABEL[stage]}
              <span className="muted font-normal">{cards.length}</span>
            </h2>
            <ul className="space-y-2">
              {cards.map((i) => (
                <li
                  key={i.company_id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    setDragging(i.company_id);
                  }}
                  onDragEnd={() => (setDragging(null), setOver(null))}
                  className="panel cursor-grab p-3 text-[13px] active:cursor-grabbing"
                  style={{ boxShadow: "var(--shadow)", opacity: dragging === i.company_id ? 0.4 : 1 }}
                >
                  <CompanyLink i={i} />
                  <div className="muted mt-0.5 text-xs">{place(i)}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    {i.score !== null && <span title={i.group_reason ?? undefined}>Score {i.score}</span>}
                    {estimate(i) && <span title="Estimated revenue">{estimate(i)}</span>}
                    {i.signal_caution ? <SignalBadge tier={null} caution={i.signal_caution} /> : i.signal_tier === "strong" && <span className="badge badge-ok">Strong sale signals</span>}
                    {i.notes > 0 && (
                      <span className="muted inline-flex items-center gap-1" title={`${i.notes} notes`}>
                        <Icon name="note" size={12} />
                        {i.notes}
                      </span>
                    )}
                  </div>
                  {(i.next_step || i.due_on) && (
                    <div className="mt-2">
                      <NextStep i={i} />
                    </div>
                  )}
                  <div className="rule mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2">
                    <StageSelect className="select-quiet" label={`Stage for ${i.display_name}`} value={i.stage} onChange={(s) => change(i.company_id, { stage: s })} />
                    <OwnerSelect className="select-quiet" label={`Owner of ${i.display_name}`} value={i.owner_id} team={team} onChange={(owner_id) => change(i.company_id, { owner_id })} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
