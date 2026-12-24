"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import type { ResultGroup } from "@/lib/types";
import { invalidate, prefetch, send, useApi } from "../../api-client";
import { Empty, ErrorNote, fmtDate, GroupBadge, money, PageHeader, SaveButton, SignalBadge, Skeleton, titleCase, type SaleSignals } from "../../ui";

type Row = {
  id: string; display_name: string; county: string | null; hq_city: string | null; hq_state: string | null; primary_domain: string | null; website: string | null; basis: string | null;
  revenue_low: number | null; revenue_high: number | null; signal_tier: SaleSignals["tier"]; signal_caution: string | null; saved: boolean;
  run_id: string | null; result_group: ResultGroup | null; score: number | null;
};
type Data = { list: { id: string; name: string; created_at: string }; companies: Row[]; can_delete: boolean; run_cap: number };
const PAGE = 100;
const none = <span className="muted">—</span>;

export default function ListPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const url = `/api/lists/${encodeURIComponent(id)}`;
  const { data, error: loadError, status } = useApi<Data>(url);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [confirm, setConfirm] = useState(false);
  const router = useRouter();
  if (!data)
    return status === 404 ? (
      <Empty icon="list" title="List not found">
        <Link href="/lists">See all lists</Link>
      </Empty>
    ) : loadError ? (
      <ErrorNote>{loadError}</ErrorNote>
    ) : (
      <Skeleton rows={8} />
    );
  const { list, companies } = data;
  const matched = companies.filter((c) => c.basis).length;
  const unsaved = companies.filter((c) => !c.saved).length;
  const act = (p: Promise<unknown>, then?: () => void) => {
    setError(null);
    p.then(then, (e: Error) => setError(e.message)).finally(() => invalidate("/api/lists", "/api/shortlist", "/api/companies/"));
  };
  return (
    <div>
      <PageHeader back={<Link href="/lists">Lists</Link>} title={list.name} sub={`${companies.length.toLocaleString()} ${companies.length === 1 ? "company" : "companies"}, ${matched} already on record, added ${fmtDate(list.created_at)}`}>
        {confirm ? (
          <>
            <span className="text-[13px]">Delete this list? Its companies stay on record.</span>
            <button className="btn" onClick={() => act(send("DELETE", url), () => router.push("/lists"))}>
              Delete list
            </button>
            <button className="btn btn-ghost" onClick={() => setConfirm(false)}>
              Keep
            </button>
          </>
        ) : (
          <>
            {data.can_delete && (
              <button className="btn btn-ghost" onClick={() => setConfirm(true)}>
                Delete
              </button>
            )}
            {unsaved > 0 && (
              <button className="btn" onClick={() => act(send("POST", `${url}/pipeline`))}>
                Add {unsaved === companies.length ? "all" : unsaved.toLocaleString()} to pipeline
              </button>
            )}
            <Link className="btn btn-primary" href={`/?list=${encodeURIComponent(id)}`}>
              Check these companies
            </Link>
          </>
        )}
      </PageHeader>
      {error && (
        <div className="mb-4">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      <div className="relative overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Company</th>
              <th>Website</th>
              <th>On record</th>
              <th>Result</th>
              <th>Est. revenue</th>
              <th>Sale signals</th>
              <th>
                <span className="sr-only">Pipeline</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {companies.slice(0, shown).map((c) => (
              <tr key={c.id}>
                <td className="min-w-[200px]">
                  <Link href={`/companies/${c.id}`} className="font-medium" style={{ color: "var(--ink)" }} onPointerEnter={() => prefetch(`/api/companies/${c.id}`)}>
                    {c.display_name}
                  </Link>
                  <div className="muted text-xs">{[c.hq_city, c.county ? `${titleCase(c.county)} County` : c.hq_state].filter(Boolean).join(", ")}</div>
                </td>
                <td className="max-w-[220px] truncate">{c.primary_domain ?? (c.website ? <span className="muted" title="From your list, not checked yet">{c.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span> : none)}</td>
                <td className="whitespace-nowrap">{c.basis ? <span title={`Matched to a company already on record: ${c.basis}`}>{c.basis[0].toUpperCase() + c.basis.slice(1)}</span> : <span className="muted">New</span>}</td>
                <td className="whitespace-nowrap">
                  {c.result_group ? (
                    <Link href={`/runs/${c.run_id}`} className="inline-flex items-center gap-2" style={{ color: "var(--ink)" }}>
                      {c.score} <GroupBadge group={c.result_group} />
                    </Link>
                  ) : (
                    <span className="muted">Not checked</span>
                  )}
                </td>
                <td className="whitespace-nowrap">{c.revenue_low != null && c.revenue_high != null ? `${money(c.revenue_low)}–${money(c.revenue_high)}` : none}</td>
                <td>{c.signal_tier || c.signal_caution ? <SignalBadge tier={c.signal_tier} caution={c.signal_caution} /> : none}</td>
                <td className="text-right">
                  <SaveButton companyId={c.id} name={c.display_name} saved={c.saved} onError={setError} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {companies.length > shown && (
        <button className="btn mt-4" onClick={() => setShown(shown + PAGE)}>
          Show more
        </button>
      )}
    </div>
  );
}
