"use client";
import Link from "next/link";
import { useState } from "react";
import { STAGE_LABEL } from "@/lib/pipeline-stages";
import type { WeeklyContent } from "@/lib/weekly";
import { invalidate, patchCache, prefetch, send, useApi } from "../api-client";
import { Empty, ErrorNote, fmtDate, PageHeader, Skeleton, titleCase } from "../ui";

type Update = { id: string; period_from: string; period_to: string; content: WeeklyContent; sent: number };
type Data = { updates: Update[]; enabled: boolean; next_at: string; weekly_email: boolean; slack: boolean; email: boolean; problems: string[]; can_manage: boolean };

export default function UpdatesPage() {
  const { data, error } = useApi<Data>("/api/updates");
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [testing, setTesting] = useState(false);
  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton rows={8} />;

  async function change(patch: { weekly_email?: boolean; enabled?: boolean }) {
    setNotice(null);
    patchCache<Data>("/api/updates", (d) => ({ ...d, ...patch }));
    await send("PATCH", "/api/updates", patch).catch((e: Error) => setNotice({ text: e.message, bad: true }));
    invalidate("/api/updates");
  }
  async function test() {
    setNotice(null);
    setTesting(true);
    await send("POST", "/api/updates/test")
      .then(() => setNotice({ text: `Test sent to ${[data!.slack && "Slack", data!.email && "your email"].filter(Boolean).join(" and ")}.` }))
      .catch((e: Error) => setNotice({ text: e.message, bad: true }));
    setTesting(false);
  }
  const next = new Date(data.next_at).toLocaleString(undefined, { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <div>
      <PageHeader title="Weekly updates" sub={data.enabled ? `Next one ${next}` : "Switched off"} />
      <div className="grid items-start gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-12">
          {data.updates.length === 0 && (
            <Empty icon="bell" title="No updates yet">
              Each Monday the license records are refreshed. Next steps that are due, what changed for your pipeline, and companies that newly show strong sale signals, will be listed here.
            </Empty>
          )}
          {data.updates.map((u) => (
            <UpdateView key={u.id} u={u} />
          ))}
        </div>
        <aside className="space-y-4 text-[13px] lg:sticky lg:top-8" aria-label="Delivery">
          <h2>Delivery</h2>
          <label className="flex items-start gap-2.5">
            <input type="checkbox" className="mt-0.5" checked={data.weekly_email} disabled={!data.email} onChange={(e) => change({ weekly_email: e.target.checked })} />
            <span>
              Email me each week
              <span className="muted block text-xs">{data.email ? "Only sent when there is something new." : "Email is not set up on this server."}</span>
            </span>
          </label>
          <p>
            Slack
            <span className="muted block text-xs">{data.slack ? "Posts to your team's channel when there is something new." : "Slack is not set up on this server."}</span>
          </p>
          {data.can_manage && (
            <div className="rule space-y-3 border-t pt-4">
              <label className="flex items-start gap-2.5">
                <input type="checkbox" className="mt-0.5" checked={data.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
                <span>
                  Run every Monday
                  <span className="muted block text-xs">For the whole team. Refreshes the license records, which is free.</span>
                </span>
              </label>
              {data.slack || data.email ? (
                <button className="btn" disabled={testing} onClick={test}>
                  {testing ? "Sending…" : "Send a test"}
                </button>
              ) : (
                <p className="muted text-xs">
                  To send updates out, set <code>SLACK_WEBHOOK_URL</code> or <code>SMTP_URL</code> and <code>EMAIL_FROM</code> on the server.
                </p>
              )}
              {data.problems.map((p) => (
                <ErrorNote key={p}>{p}</ErrorNote>
              ))}
            </div>
          )}
          {notice && (notice.bad ? <ErrorNote>{notice.text}</ErrorNote> : <p role="status">{notice.text}</p>)}
        </aside>
      </div>
    </div>
  );
}

function CompanyName({ id, name }: { id: string; name: string }) {
  return (
    <Link href={`/companies/${id}`} prefetch={false} className="font-medium" style={{ color: "var(--ink)" }} onPointerEnter={() => prefetch(`/api/companies/${id}`)}>
      {name}
    </Link>
  );
}

function UpdateView({ u }: { u: Update }) {
  const { pipeline, due, leads, leads_total, market: m, refresh_error, records_from } = u.content;
  const counts = [
    [m.joined, "newly licensed"],
    [m.left, "no longer licensed"],
    [m.holders, "changed license holder"],
    [m.transferred, "took over another company's license"],
  ] as const;
  const seen = counts.filter(([n]) => n > 0);
  return (
    <article>
      <div className="rule mb-4 flex items-baseline justify-between gap-4 border-b pb-2">
        <h2>
          {fmtDate(u.period_from)} to {fmtDate(u.period_to)}
        </h2>
        {u.sent > 0 && <span className="muted text-xs">Sent to {u.sent}</span>}
      </div>
      {refresh_error && (
        <p className="mb-4 rounded-lg px-3 py-2 text-[13px]" style={{ background: "var(--warn-bg)" }}>
          The license refresh failed that week, so this uses records from {records_from ? fmtDate(records_from) : "an earlier import"}.
        </p>
      )}
      <div className="space-y-6 text-[13px]">
        {!!due?.length && (
          <section>
            <h3 className="mb-2">Next steps due</h3>
            <ul className="space-y-2.5">
              {due.map((d) => (
                <li key={d.id}>
                  <CompanyName id={d.id} name={d.name} /> <span className="muted">{fmtDate(`${d.due_on}T00:00:00`)}</span>
                  <div>
                    {d.step}
                    {d.owner && <span className="muted"> ({d.owner})</span>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h3 className="mb-2">Your pipeline</h3>
          {pipeline.length === 0 && <p className="muted">No changes.</p>}
          <ul className="space-y-2.5">
            {pipeline.map((p) => (
              <li key={p.id}>
                <CompanyName id={p.id} name={p.name} /> <span className="muted">{STAGE_LABEL[p.stage]}</span>
                <div>{p.changes.join(". ")}</div>
              </li>
            ))}
          </ul>
        </section>
        {leads.length > 0 && (
          <section>
            <h3 className="mb-2">Newly strong sale signals</h3>
            <ul className="space-y-2.5">
              {leads.map((l) => (
                <li key={l.id}>
                  <CompanyName id={l.id} name={l.name} /> <span className="muted">{l.county ? `${titleCase(l.county)} County` : l.city ? `${l.city}, ${l.state}` : "Out of state"}</span>
                  <div className="muted">{l.reasons.join(". ")}</div>
                </li>
              ))}
            </ul>
            {leads_total > leads.length && (
              <p className="mt-3">
                <Link href={`/market?signals=strong&sort=signals&market=${u.content.leads_market ?? ""}`}>See all companies with strong signals</Link>
              </p>
            )}
          </section>
        )}
        <section>
          <h3 className="mb-2">Across the market</h3>
          <p>
            {seen.length ? seen.map(([n, label]) => `${n.toLocaleString()} ${label}`).join(", ") : "No changes in the license records"}. {seen.length > 0 && <Link href="/market?tab=changes">See the changes</Link>}
          </p>
        </section>
      </div>
    </article>
  );
}
