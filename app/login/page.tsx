"use client";
import { useEffect, useState } from "react";
import { APP_NAME } from "@/lib/brand";
import { Logo } from "../icons";
import { ErrorNote } from "../ui";

export default function LoginPage() {
  const [setup, setSetup] = useState(false);
  const [demo, setDemo] = useState(false);
  const [canReset, setCanReset] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/login")
      .then((r) => r.json())
      .then((d) => (setSetup(Boolean(d.setup)), setCanReset(Boolean(d.can_reset)), setDemo(Boolean(d.demo))))
      .catch(() => {});
  }, []);

  async function signIn(body: { email: string; password: string } | { demo: true }) {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      // Stays busy while the next page loads.
      if (r.ok) return void (window.location.href = "/");
      const d = await r.json().catch(() => ({}));
      setError(d.error ?? "Sign-in failed.");
    } catch {
      setError("Can't reach the server. Check your connection.");
    }
    setBusy(false);
  }

  if (demo)
    return (
      <main className="grid min-h-dvh place-items-center px-4 pb-24" style={{ background: "var(--side)" }}>
        <div className="panel w-full max-w-sm space-y-4 p-7" style={{ borderRadius: 14, boxShadow: "var(--shadow)" }}>
          <Logo size={32} />
          <h1 className="text-xl">Try {APP_NAME}</h1>
          <p className="muted text-[13px]">Look around with sample data. Every company, person and figure in it is made up.</p>
          {error && <ErrorNote>{error}</ErrorNote>}
          <button className="btn btn-primary w-full" disabled={busy} onClick={() => signIn({ demo: true })}>
            {busy ? "Opening…" : "Open the demo"}
          </button>
        </div>
      </main>
    );

  return (
    <main className="grid min-h-dvh place-items-center px-4 pb-24" style={{ background: "var(--side)" }}>
      <form
        className="panel w-full max-w-sm space-y-4 p-7"
        style={{ borderRadius: 14, boxShadow: "var(--shadow)" }}
        onSubmit={async (e) => {
          e.preventDefault();
          // Read from the form, not state: a password manager can fill it in before the page is interactive.
          const value = (id: string) => (e.currentTarget.elements.namedItem(id) as HTMLInputElement).value;
          const [email, password] = [value("email"), value("password")];
          await signIn({ email, password });
        }}
      >
        <Logo size={32} />
        <h1 className="text-xl">{setup ? "Create the first admin account" : `Sign in to ${APP_NAME}`}</h1>
        {setup && (
          <p className="muted text-[13px]">
            No accounts exist yet. Enter your email and the APP_PASSWORD value from .env.local. That creates the first admin account; add teammates
            from the Admin page afterwards.
          </p>
        )}
        <label className="block">
          <span className="text-[13px] font-medium">Email</span>
          <input id="email" className="input mt-1 w-full" type="email" autoComplete="username" autoFocus required />
        </label>
        <label className="block">
          <span className="text-[13px] font-medium">Password</span>
          <input id="password" className="input mt-1 w-full" type="password" autoComplete="current-password" required />
        </label>
        {error && <ErrorNote>{error}</ErrorNote>}
        <button className="btn btn-primary w-full" disabled={busy}>
          {busy ? "Signing in…" : setup ? "Create admin and sign in" : "Sign in"}
        </button>
        {!setup && (
          <p className="muted text-center text-[13px]">{canReset ? <a href="/reset">Forgot your password?</a> : "Forgot your password? Ask an admin to set a new one."}</p>
        )}
      </form>
    </main>
  );
}
