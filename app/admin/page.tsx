"use client";
import { useCallback, useEffect, useState } from "react";

type User = { id: string; email: string; name: string; role: "admin" | "member"; disabled: boolean; created_at: string; last_login_at: string | null };
type AuditRow = { id: string; action: string; target_type: string | null; target_id: string | null; detail: Record<string, unknown>; created_at: string; email: string | null };
type Queue = { queued: number; running: number; done_24h: number; failed_24h: number; worker_last_seen_s: number | null; live_workers: number };
type FailedJob = { id: string; kind: string; run_id: string | null; attempts: number; last_error: string | null; finished_at: string | null };

const ACTION_LABEL: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.login_failed": "Failed sign-in",
  "auth.logout": "Signed out",
  "user.bootstrap_admin": "Created the first admin",
  "user.create": "Added a user",
  "user.update": "Changed a user",
  "run.create": "Started a run",
  "run.continue": "Queued more work",
  "run.stop": "Stopped a run",
  "shortlist.add": "Saved to shortlist",
  "shortlist.remove": "Removed from shortlist",
  "export.run_csv": "Exported a run",
  "export.shortlist_csv": "Exported the shortlist",
};

function fmt(d: string | null) {
  return d ? new Date(d).toLocaleString() : "Never";
}

function detailText(a: AuditRow): string {
  const d = a.detail ?? {};
  const bits = Object.entries(d)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  return bits.join(", ");
}

export default function AdminPage() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [failed, setFailed] = useState<FailedJob[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ email: "", name: "", role: "member", password: "" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [u, a] = await Promise.all([fetch("/api/users"), fetch("/api/audit")]);
    if (u.status === 401) return (window.location.href = "/login");
    if (u.status === 403) return setError("Only admins can open this page.");
    if (!u.ok || !a.ok) return setError("Could not load admin data.");
    setUsers((await u.json()).users);
    const d = await a.json();
    setAudit(d.audit);
    setQueue(d.queue);
    setFailed(d.failed_jobs);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function addUser(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    const r = await fetch("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(form) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) return setNotice(d.error ?? "Could not add the user.");
    setNotice(`Added ${d.user.email}. Share the password with them directly.`);
    setForm({ email: "", name: "", role: "member", password: "" });
    load();
  }

  async function patch(u: User, body: Partial<Pick<User, "role" | "disabled">>) {
    setNotice(null);
    const r = await fetch(`/api/users/${encodeURIComponent(u.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) setNotice(d.error ?? "Could not change the user.");
    load();
  }

  if (error) return <p style={{ color: "var(--bad)" }}>{error}</p>;
  if (!users) return <p className="muted">Loading…</p>;

  const workerLine =
    queue == null
      ? ""
      : queue.live_workers > 0
        ? `Worker running (last check-in ${queue.worker_last_seen_s}s ago)`
        : queue.worker_last_seen_s == null
          ? "No worker has checked in yet"
          : `No worker has checked in for ${Math.round(queue.worker_last_seen_s / 60)} min`;

  return (
    <div className="space-y-8">
      <h1 className="text-xl font-semibold">Admin</h1>

      <section>
        <h2 className="font-semibold">Background work</h2>
        {queue && (
          <div className="panel mt-2 flex flex-wrap gap-x-6 gap-y-1 px-3 py-2 text-sm">
            <span style={queue.live_workers === 0 && queue.queued > 0 ? { color: "var(--bad)" } : undefined}>{workerLine}</span>
            <span>{queue.queued} waiting</span>
            <span>{queue.running} running</span>
            <span>{queue.done_24h} finished in the last day</span>
            <span style={queue.failed_24h ? { color: "var(--bad)" } : undefined}>{queue.failed_24h} failed in the last day</span>
          </div>
        )}
        {failed.length > 0 && (
          <div className="panel mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="muted text-left text-xs">
                <tr>
                  <th className="px-3 py-1.5 font-medium">Failed job</th>
                  <th className="px-3 py-1.5 font-medium">Run</th>
                  <th className="px-3 py-1.5 font-medium">Tries</th>
                  <th className="px-3 py-1.5 font-medium">Error</th>
                  <th className="px-3 py-1.5 font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {failed.map((j) => (
                  <tr key={j.id} className="border-t rule align-top">
                    <td className="px-3 py-2">{j.kind}</td>
                    <td className="px-3 py-2">{j.run_id ? <a href={`/runs/${j.run_id}`}>Open run</a> : ""}</td>
                    <td className="px-3 py-2">{j.attempts}</td>
                    <td className="px-3 py-2">{j.last_error}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmt(j.finished_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="font-semibold">Users</h2>
        <div className="panel mt-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="muted text-left text-xs">
              <tr>
                <th className="px-3 py-1.5 font-medium">Email</th>
                <th className="px-3 py-1.5 font-medium">Name</th>
                <th className="px-3 py-1.5 font-medium">Role</th>
                <th className="px-3 py-1.5 font-medium">Last sign-in</th>
                <th className="px-3 py-1.5 font-medium">Access</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-t rule align-top">
                  <td className="px-3 py-2">{u.email}</td>
                  <td className="px-3 py-2">{u.name}</td>
                  <td className="px-3 py-2">
                    <select id={`role-${u.id}`} className="input" value={u.role} onChange={(e) => patch(u, { role: e.target.value as User["role"] })} aria-label={`Role for ${u.email}`}>
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                    </select>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{fmt(u.last_login_at)}</td>
                  <td className="px-3 py-2">
                    <button className="btn" onClick={() => patch(u, { disabled: !u.disabled })}>
                      {u.disabled ? "Turn access back on" : "Turn off access"}
                    </button>
                    {u.disabled && <span className="muted ml-2">Access off</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form className="panel mt-3 grid gap-3 p-3 text-sm sm:grid-cols-[1fr_1fr_auto_1fr_auto] sm:items-end" onSubmit={addUser}>
          <label className="block">
            <span className="muted">Email</span>
            <input id="new-email" className="input mt-1 w-full" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
          <label className="block">
            <span className="muted">Name</span>
            <input id="new-name" className="input mt-1 w-full" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="block">
            <span className="muted">Role</span>
            <select id="new-role" className="input mt-1 w-full" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <label className="block">
            <span className="muted">Starting password (12+ characters)</span>
            <input id="new-password" className="input mt-1 w-full" type="password" autoComplete="new-password" required minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </label>
          <button className="btn btn-primary" disabled={saving}>
            {saving ? "Adding…" : "Add user"}
          </button>
        </form>
        {notice && <p className="mt-2 text-sm">{notice}</p>}
      </section>

      <section>
        <h2 className="font-semibold">Activity</h2>
        <p className="muted text-sm">The latest 200 actions: sign-ins, runs, shortlist changes, exports and account changes.</p>
        <div className="panel mt-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="muted text-left text-xs">
              <tr>
                <th className="px-3 py-1.5 font-medium">When</th>
                <th className="px-3 py-1.5 font-medium">Who</th>
                <th className="px-3 py-1.5 font-medium">What</th>
                <th className="px-3 py-1.5 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {audit.map((a) => (
                <tr key={a.id} className="border-t rule align-top">
                  <td className="px-3 py-2 whitespace-nowrap">{fmt(a.created_at)}</td>
                  <td className="px-3 py-2">{a.email ?? "Unknown"}</td>
                  <td className="px-3 py-2">
                    {ACTION_LABEL[a.action] ?? a.action}
                    {a.target_type === "run" && a.target_id ? (
                      <>
                        {" "}
                        <a href={`/runs/${a.target_id}`}>Open run</a>
                      </>
                    ) : null}
                  </td>
                  <td className="muted px-3 py-2">{detailText(a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
