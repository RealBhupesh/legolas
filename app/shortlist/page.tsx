"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { GROUP_LABEL } from "@/lib/score";
import type { ResultGroup } from "@/lib/types";
import { fmtDate } from "../ui";

interface Item {
  company_id: string;
  added_at: string;
  display_name: string;
  primary_domain: string | null;
  hq_city: string | null;
  hq_state: string | null;
  run_id: string | null;
  result_group: ResultGroup | null;
  score: number | null;
  group_reason: string | null;
  thesis_text: string | null;
}

export default function ShortlistPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const load = useCallback(async () => {
    const r = await fetch("/api/shortlist");
    if (r.ok) setItems(((await r.json()) as { items: Item[] }).items);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Shortlist</h1>
        <a className="btn" href="/api/shortlist/export.csv">
          Export CSV
        </a>
      </div>
      {items === null ? (
        <p className="muted mt-4">Loading…</p>
      ) : items.length === 0 ? (
        <p className="muted mt-4">Nothing saved yet. Star a company on a run's results to keep it here.</p>
      ) : (
        <table className="panel mt-4 w-full text-sm">
          <thead className="muted text-left text-xs">
            <tr>
              <th className="px-3 py-1.5 font-medium">Company</th>
              <th className="px-3 py-1.5 font-medium">Location</th>
              <th className="px-3 py-1.5 font-medium">Group (latest run)</th>
              <th className="px-3 py-1.5 font-medium">Score</th>
              <th className="px-3 py-1.5 font-medium">From thesis</th>
              <th className="px-3 py-1.5 font-medium">Saved</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.company_id} className="border-t rule align-top">
                <td className="px-3 py-2">
                  <div className="font-medium">{i.display_name}</div>
                  <div className="muted text-xs">{i.primary_domain ?? "no website identity"}</div>
                </td>
                <td className="px-3 py-2">{[i.hq_city, i.hq_state].filter(Boolean).join(", ") || "—"}</td>
                <td className="px-3 py-2">
                  {i.result_group ? GROUP_LABEL[i.result_group] : "—"}
                  {i.group_reason && <div className="muted text-xs">{i.group_reason}</div>}
                </td>
                <td className="px-3 py-2">{i.score ?? "—"}</td>
                <td className="px-3 py-2">{i.run_id ? <Link href={`/runs/${i.run_id}`}>{i.thesis_text}</Link> : "—"}</td>
                <td className="px-3 py-2">{fmtDate(i.added_at)}</td>
                <td className="px-3 py-2">
                  <button
                    className="btn"
                    onClick={async () => {
                      await fetch(`/api/shortlist?company_id=${encodeURIComponent(i.company_id)}`, { method: "DELETE" });
                      load();
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
