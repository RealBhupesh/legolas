"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { STAGE_LABEL, STAGES, type Stage } from "@/lib/pipeline-stages";
import { prefetch, useApi } from "../api-client";
import { Icon } from "../icons";
import { Empty, ErrorNote, fmtDate, GroupBadge, money, OwnerSelect, PageHeader, SaveButton, SignalBadge, Skeleton, StageSelect, titleCase, updatePipeline, type PipelineItem, type TeamMember } from "../ui";

export default function PipelinePage() {
  const { data, error: loadError } = useApi<{ items: PipelineItem[]; team: TeamMember[] }>("/api/shortlist");
  const [view, setView] = useState<"board" | "table">("board");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (localStorage.getItem("pipeline-view") === "table") setView("table");
  }, []);

  if (!data) return loadError ? <ErrorNote>{loadError}</ErrorNote> : <Skeleton rows={8} />;
  const { items, team } = data;
  const open = items.filter((i) => i.stage !== "passed").length;
  const change = (id: string, c: { stage?: Stage; owner_id?: string | null }) => {
    setError(null);
    updatePipeline(id, c).catch((e: Error) => setError(e.message));
  };

  return (
    <div>
      <PageHeader title="Pipeline" sub={items.length ? `${open} active, ${items.length - open} passed` : undefined}>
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
      {items.length === 0 ? (
        <Empty icon="star" title="Nothing here yet">
          Star a company in a run or on the <Link href="/market">Market</Link> to start working on it.
        </Empty>
      ) : view === "board" ? (
        <Board items={items} team={team} change={change} />
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Stage</th>
                <th>Owner</th>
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
function Board({ items, team, change }: { items: PipelineItem[]; team: TeamMember[]; change: (id: string, c: { stage?: Stage; owner_id?: string | null }) => void }) {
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
