"use client";
import { useEffect, useState } from "react";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/login")
      .then((r) => r.json())
      .then((d) => setSetup(Boolean(d.setup)))
      .catch(() => {});
  }, []);

  return (
    <div className="mx-auto mt-24 max-w-sm">
      <form
        className="panel space-y-3 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
          const d = await r.json().catch(() => ({}));
          setBusy(false);
          if (r.ok) window.location.href = "/";
          else setError(d.error ?? "Sign-in failed.");
        }}
      >
        <h1 className="text-lg font-semibold">{setup ? "Create the first admin account" : "Sign in to Deal Discovery"}</h1>
        {setup && (
          <p className="muted text-sm">
            {process.env.NEXT_PUBLIC_LEGOLAS_FIXTURE_DEMO === "1"
              ? "Use the demo email and password printed in your terminal."
              : "Enter your email and the APP_PASSWORD value from .env.local to create the first admin account."}
          </p>
        )}
        <label className="block">
          <span className="muted text-sm">Email</span>
          <input id="email" className="input mt-1 w-full" type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="block">
          <span className="muted text-sm">Password</span>
          <input id="password" className="input mt-1 w-full" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="text-sm" style={{ color: "var(--bad)" }}>{error}</p>}
        <button className="btn btn-primary w-full justify-center" disabled={busy || !password || !email}>
          {busy ? "Signing in…" : setup ? "Create admin and sign in" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
