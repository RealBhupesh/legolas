"use client";
import { useState } from "react";
import { send, useApi } from "../api-client";
import type { Me } from "../shell";
import { ErrorNote, PageHeader, Skeleton } from "../ui";

export default function AccountPage() {
  const { data } = useApi<{ user: Me }>("/api/me");
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return <Skeleton rows={4} />;
  return (
    <div>
      <PageHeader title="Your account" sub={data.user.email} />
      <form
        className="max-w-sm space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const value = (id: string) => (form.elements.namedItem(id) as HTMLInputElement).value;
          setBusy(true);
          setNotice(null);
          try {
            await send("POST", "/api/me/password", { current: value("current"), password: value("password") });
            form.reset();
            setNotice({ text: "Password changed. Your other devices were signed out." });
          } catch (err) {
            setNotice({ text: (err as Error).message, bad: true });
          }
          setBusy(false);
        }}
      >
        <h2>Change password</h2>
        <input type="hidden" autoComplete="username" value={data.user.email} readOnly />
        <label className="block text-[13px] font-medium">
          Current password
          <input id="current" className="input mt-1 w-full font-normal" type="password" autoComplete="current-password" required />
        </label>
        <label className="block text-[13px] font-medium">
          New password
          <input id="password" className="input mt-1 w-full font-normal" type="password" autoComplete="new-password" minLength={12} required />
          <span className="muted mt-1 block text-xs font-normal">At least 12 characters.</span>
        </label>
        {notice && (notice.bad ? <ErrorNote>{notice.text}</ErrorNote> : <p role="status" className="text-[13px]">{notice.text}</p>)}
        <button className="btn btn-primary" disabled={busy}>
          Change password
        </button>
      </form>
    </div>
  );
}
