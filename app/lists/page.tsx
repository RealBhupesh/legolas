"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { guessColumns, LIST_FIELDS, MAX_LIST_ROWS, parseTable, toListRows, type ListField } from "@/lib/list-csv";
import { invalidate, prefetch, send, useApi } from "../api-client";
import { Icon } from "../icons";
import { ago, ErrorNote, PageHeader, Skeleton } from "../ui";

type ListItem = { id: string; name: string; companies: number; created_at: string; user_name: string; user_email: string };
const LABEL: Record<ListField, string> = { name: "Company name", website: "Website", city: "City", state: "State", phone: "Phone" };

export default function ListsPage() {
  const { data, error } = useApi<{ lists: ListItem[] }>("/api/lists");
  const [adding, setAdding] = useState(false);
  const router = useRouter();
  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton rows={6} />;
  const open = adding || data.lists.length === 0;
  return (
    <div>
      <PageHeader title="Lists" sub="Companies you bring in from a spreadsheet, a broker or another tool">
        {!open && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} />
            Import a list
          </button>
        )}
      </PageHeader>
      {open && <Import onCancel={data.lists.length ? () => setAdding(false) : undefined} />}
      {data.lists.length > 0 && (
        <div className="relative overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>List</th>
                <th>Companies</th>
                <th className="hidden sm:table-cell">Added by</th>
                <th className="text-right">When</th>
              </tr>
            </thead>
            <tbody>
              {data.lists.map((l) => (
                <tr key={l.id} className="link" onClick={() => router.push(`/lists/${l.id}`)} onPointerEnter={() => prefetch(`/api/lists/${l.id}`)}>
                  <td>
                    <Link href={`/lists/${l.id}`} className="font-medium" style={{ color: "var(--ink)" }}>
                      {l.name}
                    </Link>
                  </td>
                  <td>{l.companies.toLocaleString()}</td>
                  <td className="muted hidden sm:table-cell">{l.user_name || l.user_email}</td>
                  <td className="muted whitespace-nowrap text-right">{ago(l.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Import({ onCancel }: { onCancel?: () => void }) {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [table, setTable] = useState<string[][] | null>(null);
  const [columns, setColumns] = useState<Record<ListField, number>>({ name: -1, website: -1, city: -1, state: -1, phone: -1 });
  const [name, setName] = useState("");
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => (table ? toListRows(table.slice(1), columns) : []), [table, columns]);

  function read(text: string, title: string) {
    setError(null);
    const t = parseTable(text);
    if (t.length < 2) return setError("That has no rows. The first line should name the columns, with one company on each line after it.");
    setTable(t);
    setColumns(guessColumns(t[0]));
    setName(title.slice(0, 80));
  }
  async function choose(f: File | undefined) {
    if (!f) return;
    if (/\.xlsx?$/i.test(f.name)) return setError("Excel files can't be read here. In Excel, choose Save As and pick CSV.");
    if (f.size > 5_000_000) return setError("That file is over 5 MB.");
    read(await f.text(), f.name.replace(/\.[^.]+$/, ""));
  }
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await send<{ id: string }>("POST", "/api/lists", { name, rows });
      invalidate("/api/lists");
      router.push(`/lists/${r.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <section className="panel mb-10 max-w-3xl p-5" aria-label="Import a list">
      {!table ? (
        <>
          <div className="flex flex-wrap items-center gap-3" onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), void choose(e.dataTransfer.files[0]))}>
            <input ref={file} type="file" accept=".csv,.tsv,.txt,text/csv" className="hidden" aria-label="CSV file" onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ""))} />
            <button className="btn btn-primary" onClick={() => file.current?.click()}>
              Choose a CSV file
            </button>
            <span className="muted text-[13px]">or drop it here, or paste rows from a spreadsheet below</span>
          </div>
          <textarea
            className="input mt-4 block min-h-28 w-full resize-y"
            aria-label="Paste rows"
            placeholder={"Company\tWebsite\tCity\tState\nExample Air Co\texampleair.com\tHouston\tTX"}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <div className="mt-3 flex items-center gap-2">
            {paste.trim() && (
              <button className="btn" onClick={() => read(paste, "Pasted list")}>
                Read rows
              </button>
            )}
            {onCancel && (
              <button className="btn btn-ghost" onClick={onCancel}>
                Cancel
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <label className="block text-[13px]">
            <span className="mb-1 block font-medium">List name</span>
            <input className="input w-full max-w-sm" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="mt-5 grid gap-x-4 gap-y-3 sm:grid-cols-3">
            {LIST_FIELDS.map((f) => (
              <label key={f} className="block text-[13px]">
                <span className="mb-1 block font-medium">{LABEL[f]}</span>
                <select className="input w-full" value={columns[f]} onChange={(e) => setColumns({ ...columns, [f]: Number(e.target.value) })}>
                  <option value={-1}>{f === "name" ? "Choose a column" : "Not in this file"}</option>
                  {table[0].map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Column ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {rows.length > 0 && (
            <div className="relative mt-5 overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>{LIST_FIELDS.filter((f) => columns[f] >= 0).map((f) => <th key={f}>{LABEL[f]}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.slice(0, 4).map((r, i) => (
                    <tr key={i}>
                      {LIST_FIELDS.filter((f) => columns[f] >= 0).map((f) => (
                        <td key={f}>{r[f] ?? <span className="muted">—</span>}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button className="btn btn-primary" disabled={busy || !name.trim() || !rows.length || rows.length > MAX_LIST_ROWS} onClick={save}>
              {busy ? "Importing…" : `Import ${rows.length.toLocaleString()} ${rows.length === 1 ? "company" : "companies"}`}
            </button>
            <button className="btn btn-ghost" onClick={() => setTable(null)}>
              Back
            </button>
            {rows.length > MAX_LIST_ROWS && <span className="text-[13px]" style={{ color: "var(--bad)" }}>A list can hold up to {MAX_LIST_ROWS.toLocaleString()} companies.</span>}
            {!rows.length && <span className="muted text-[13px]">Choose the column that holds the company name.</span>}
          </div>
        </>
      )}
      {error && (
        <div className="mt-3">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </section>
  );
}
