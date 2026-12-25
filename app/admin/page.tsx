"use client";
import Link from "next/link";
import { useState } from "react";
import { invalidate, send, useApi } from "../api-client";
import { ago, Empty, ErrorNote, PageHeader, Popover, Skeleton, Tabs } from "../ui";

type User = { id: string; email: string; name: string; role: "admin" | "member"; disabled: boolean; created_at: string; last_login_at: string | null };
type AuditRow = { id: string; action: string; target_type: string | null; target_id: string | null; detail: Record<string, unknown>; created_at: string; email: string | null };
type Queue = { queued: number; running: number; done_24h: number; failed_24h: number; worker_last_seen_s: number | null; live_workers: number };
type FailedJob = { id: string; kind: string; run_id: string | null; attempts: number; last_error: string | null; finished_at: string | null };
type Tab = "users" | "activity" | "work";

const ACTION_LABEL: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.login_failed": "Failed sign-in",
  "auth.logout": "Signed out",
  "user.bootstrap_admin": "Created the first admin",
  "user.create": "Added a user",
  "user.update": "Changed a user",
  "user.password_change": "Changed their password",
  "user.password_reset": "Reset their password",
  "user.password_reset_failed": "Couldn't send a reset email",
  "run.create": "Started a run",
  "run.continue": "Queued more work",
  "run.stop": "Stopped a run",
  "shortlist.add": "Added to the pipeline",
  "shortlist.update": "Changed a pipeline company",
  "shortlist.remove": "Removed from the pipeline",
  "note.add": "Added a note",
  "note.delete": "Deleted a note",
  "view.save": "Saved a Market view",
  "view.delete": "Deleted a Market view",
  "updates.settings": "Changed weekly update settings",
  "updates.test": "Sent a test update",
  "export.run_csv": "Exported a run",
  "export.shortlist_csv": "Exported the pipeline",
  "export.market_csv": "Exported the Market",
};

function When({ at }: { at: string | null }) {
  return at ? (
    <time dateTime={at} title={new Date(at).toLocaleString()}>
      {ago(at)}
    </time>
  ) : (
    <>Never</>
  );
}

function detailText(a: AuditRow): string {
  return Object.entries(a.detail ?? {})
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
}

export default function AdminPage() {
  const { data: people, error, status } = useApi<{ users: User[] }>("/api/users");
  const { data: log, error: logError } = useApi<{ audit: AuditRow[]; queue: Queue; failed_jobs: FailedJob[] }>("/api/audit");
  const [tab, setTab] = useState<Tab>("users");
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [settingFor, setSettingFor] = useState<string | null>(null);

  if (status === 403) return <ErrorNote>Only admins can open this page.</ErrorNote>;
  if (error && !people) return <ErrorNote>{error}</ErrorNote>;
  const users = people?.users;
  const queue = log?.queue;
  const settingUser = users?.find((u) => u.id === settingFor);

  async function patch(u: User, body: Partial<Pick<User, "role" | "disabled">> & { password?: string }, done?: string) {
    setNotice(null);
    try {
      await send("PATCH", `/api/users/${encodeURIComponent(u.id)}`, body);
      if (done) setNotice({ text: done });
    } catch (e) {
      setNotice({ text: (e as Error).message, bad: true });
    }
    invalidate("/api/users", "/api/audit");
  }

  return (
    <div>
      <PageHeader title="Admin">
        <Popover align="right" className="btn btn-primary" trigger="Add user">
          {(close) => (
            <AddUser
              onAdded={(email) => {
                close();
                setNotice({ text: `Added ${email}. Share the password with them directly.` });
                invalidate("/api/users", "/api/audit");
              }}
            />
          )}
        </Popover>
      </PageHeader>
      {(notice || logError) && (
        <div className="mb-4" role="status">
          {notice && !notice.bad ? (
            <p className="rounded-lg px-3 py-2 text-[13px]" style={{ background: "var(--accent-bg)" }}>
              {notice.text}
            </p>
          ) : (
            <ErrorNote>{notice?.text ?? logError}</ErrorNote>
          )}
        </div>
      )}
      {queue && queue.live_workers === 0 && queue.queued > 0 && (
        <div className="mb-4">
          <ErrorNote>
            {queue.queued} {queue.queued === 1 ? "job is" : "jobs are"} waiting and no worker is running. Start one with <code>npm run worker</code>.
          </ErrorNote>
        </div>
      )}
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "users", label: "Users", count: users?.length },
          { key: "activity", label: "Activity" },
          { key: "work", label: "Background work", count: queue?.failed_24h ? queue.failed_24h : undefined },
        ]}
      />

      {tab === "users" &&
        (!users ? (
          <Skeleton />
        ) : (
          <>
            {settingUser && (
              <SetPassword
                key={settingUser.id}
                email={settingUser.email}
                onCancel={() => setSettingFor(null)}
                onSet={(password) => {
                  setSettingFor(null);
                  void patch(settingUser, { password }, `New password set for ${settingUser.email}. Share it with them directly; their open sessions were signed out.`);
                }}
              />
            )}
            <div className="relative overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Role</th>
                    <th>Last sign-in</th>
                    <th>
                      <span className="sr-only">Access</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <span className="font-medium">{u.name || u.email}</span> {u.disabled && <span className="badge badge-off ml-1">Access off</span>}
                        {u.name && <div className="muted text-xs">{u.email}</div>}
                      </td>
                      <td>
                        <select className="input" value={u.role} onChange={(e) => patch(u, { role: e.target.value as User["role"] })} aria-label={`Role for ${u.email}`}>
                          <option value="member">Member</option>
                          <option value="admin">Admin</option>
                        </select>
                      </td>
                      <td className="muted whitespace-nowrap">
                        <When at={u.last_login_at} />
                      </td>
                      <td>
                        <div className="flex justify-end gap-2">
                        <button className="btn" aria-expanded={settingFor === u.id} onClick={() => setSettingFor(settingFor === u.id ? null : u.id)}>
                          Set password
                        </button>
                        <button className="btn" onClick={() => patch(u, { disabled: !u.disabled })}>
                          {u.disabled ? "Turn access back on" : "Turn off access"}
                        </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ))}

      {tab === "activity" &&
        (!log ? (
          <Skeleton />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>What</th>
                  <th>Who</th>
                  <th>Details</th>
                  <th className="text-right">When</th>
                </tr>
              </thead>
              <tbody>
                {log.audit.map((a) => (
                  <tr key={a.id}>
                    <td className="whitespace-nowrap">
                      {a.target_type === "run" && a.target_id ? <Link href={`/runs/${a.target_id}`}>{ACTION_LABEL[a.action] ?? a.action}</Link> : ACTION_LABEL[a.action] ?? a.action}
                    </td>
                    <td>{a.email ?? "Unknown"}</td>
                    <td className="muted break-words">{detailText(a)}</td>
                    <td className="muted whitespace-nowrap text-right">
                      <When at={a.created_at} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted mt-3 text-xs">The latest 200 actions.</p>
          </div>
        ))}

      {tab === "work" &&
        (!log || !queue ? (
          <Skeleton />
        ) : (
          <>
            <p className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
              <span className="inline-flex items-center gap-2">
                <span className="h-2 w-2 rounded-full" style={{ background: queue.live_workers > 0 ? "var(--ok)" : "var(--rule-strong)" }} />
                {queue.live_workers > 0
                  ? `Worker running, last check-in ${queue.worker_last_seen_s}s ago`
                  : queue.worker_last_seen_s == null
                    ? "No worker has checked in yet"
                    : `No worker has checked in for ${Math.round(queue.worker_last_seen_s / 60)} min`}
              </span>
              <span className="muted">{queue.queued} waiting</span>
              <span className="muted">{queue.running} running</span>
              <span className="muted">{queue.done_24h} finished in the last day</span>
              <span className={queue.failed_24h ? undefined : "muted"} style={queue.failed_24h ? { color: "var(--bad)" } : undefined}>
                {queue.failed_24h} failed in the last day
              </span>
            </p>
            {log.failed_jobs.length === 0 ? (
              <Empty icon="check" title="No failed jobs" />
            ) : (
              <div className="relative overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Failed job</th>
                      <th>Error</th>
                      <th>Tries</th>
                      <th className="text-right">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {log.failed_jobs.map((j) => (
                      <tr key={j.id}>
                        <td className="whitespace-nowrap">{j.run_id ? <Link href={`/runs/${j.run_id}`}>{j.kind}</Link> : j.kind}</td>
                        <td className="break-words">{j.last_error}</td>
                        <td>{j.attempts}</td>
                        <td className="muted whitespace-nowrap text-right">
                          <When at={j.finished_at} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ))}
    </div>
  );
}

function SetPassword({ email, onSet, onCancel }: { email: string; onSet: (password: string) => void; onCancel: () => void }) {
  return (
    <form
      className="panel mb-4 flex flex-wrap items-end gap-2 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSet((e.currentTarget.elements.namedItem("new-password") as HTMLInputElement).value);
      }}
    >
      <label className="min-w-56 flex-1 text-[13px] font-medium">
        New password for {email}
        <input name="new-password" className="input mt-1 w-full font-normal" type="text" autoComplete="off" autoFocus minLength={12} required placeholder="At least 12 characters" />
      </label>
      <button className="btn btn-primary">Set password</button>
      <button type="button" className="btn" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function AddUser({ onAdded }: { onAdded: (email: string) => void }) {
  const [form, setForm] = useState({ email: "", name: "", role: "member", password: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = (k: keyof typeof form) => ({ value: form[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <form
      className="w-72 max-w-full space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        try {
          onAdded((await send<{ user: User }>("POST", "/api/users", form)).user.email);
        } catch (err) {
          setError((err as Error).message);
          setSaving(false);
        }
      }}
    >
      <label className="block">
        Email
        <input id="new-email" className="input mt-1 w-full" type="email" required autoFocus {...field("email")} />
      </label>
      <label className="block">
        Name
        <input id="new-name" className="input mt-1 w-full" {...field("name")} />
      </label>
      <label className="block">
        Role
        <select id="new-role" className="input mt-1 w-full" {...field("role")}>
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </select>
      </label>
      <label className="block">
        Starting password
        <input id="new-password" className="input mt-1 w-full" type="password" autoComplete="new-password" required minLength={12} placeholder="At least 12 characters" {...field("password")} />
      </label>
      {error && <ErrorNote>{error}</ErrorNote>}
      <button className="btn btn-primary w-full" disabled={saving}>
        {saving ? "Adding…" : "Add user"}
      </button>
    </form>
  );
}
