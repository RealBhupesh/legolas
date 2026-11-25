"use client";
import { useState } from "react";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto mt-24 max-w-sm">
      <form
        className="panel space-y-3 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
          setBusy(false);
          if (r.ok) window.location.href = "/";
          else setError("Wrong password. It is the APP_PASSWORD value in .env.local.");
        }}
      >
        <h1 className="text-lg font-semibold">Sign in to Deal Discovery</h1>
        <label className="block">
          <span className="muted text-sm">Password</span>
          <input className="input mt-1 w-full" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="text-sm" style={{ color: "var(--bad)" }}>{error}</p>}
        <button className="btn btn-primary w-full justify-center" disabled={busy || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
