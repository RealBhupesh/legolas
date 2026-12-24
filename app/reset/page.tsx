"use client";
import { useEffect, useState } from "react";
import { APP_NAME } from "@/lib/brand";
import { Logo } from "../icons";
import { ErrorNote } from "../ui";

/** Without a link: ask for one. With a link's token after "#": choose the new password. */
export default function ResetPage() {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => setToken(window.location.hash.slice(1)), []);
  if (token === null) return null;

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = (id: string) => (e.currentTarget.elements.namedItem(id) as HTMLInputElement).value;
    const body = token ? { token, password: value("password") } : { email: value("email") };
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/password-reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (r.ok) setDone(true);
      else setError((await r.json().catch(() => ({}))).error ?? "Something went wrong.");
    } catch {
      setError("Can't reach the server. Check your connection.");
    }
    setBusy(false);
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4 pb-24" style={{ background: "var(--side)" }}>
      <form className="panel w-full max-w-sm space-y-4 p-7" style={{ borderRadius: 14, boxShadow: "var(--shadow)" }} onSubmit={submit}>
        <Logo size={32} />
        <h1 className="text-xl">{token ? "Choose a new password" : `Reset your ${APP_NAME} password`}</h1>
        {done ? (
          <p role="status" className="text-[13px]">
            {token ? "Your password is changed, and every open session was signed out." : "If that email has an account, a link is on its way. It works for an hour."}
          </p>
        ) : token ? (
          <label className="block">
            <span className="text-[13px] font-medium">New password</span>
            <input id="password" className="input mt-1 w-full" type="password" autoComplete="new-password" minLength={12} autoFocus required />
            <span className="muted mt-1 block text-xs">At least 12 characters.</span>
          </label>
        ) : (
          <label className="block">
            <span className="text-[13px] font-medium">Email</span>
            <input id="email" className="input mt-1 w-full" type="email" autoComplete="username" autoFocus required />
          </label>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        {!done && (
          <button className="btn btn-primary w-full" disabled={busy}>
            {token ? "Change password" : "Email me a link"}
          </button>
        )}
        <a href="/login" className="block text-center text-[13px]">
          {done && token ? "Sign in" : "Back to sign in"}
        </a>
      </form>
    </main>
  );
}
