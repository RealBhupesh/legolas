"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type Me = { email: string; role: "admin" | "member" };

export function Nav() {
  const path = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    if (path === "/login") return;
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setMe(d?.user ?? null))
      .catch(() => setMe(null));
  }, [path]);

  if (path === "/login") return null;
  const item = (href: string, label: string) => {
    const active = href === "/" ? path === "/" : path.startsWith(href);
    return (
      <Link href={href} className={`px-2 py-1 no-underline ${active ? "font-semibold" : "muted"}`} style={{ color: active ? "var(--ink)" : undefined }}>
        {label}
      </Link>
    );
  };
  return (
    <header className="border-b rule" style={{ background: "var(--panel)" }}>
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-4 px-4 py-2">
        <span className="font-semibold">Deal Discovery</span>
        <nav className="flex min-w-0 flex-wrap gap-1">
          {item("/", "Search")}
          {item("/market", "Market")}
          {item("/shortlist", "Shortlist")}
          {me?.role === "admin" && item("/admin", "Admin")}
        </nav>
        <span className="muted ml-auto min-w-0 text-sm [overflow-wrap:anywhere]">{me?.email}</span>
        <button
          className="btn"
          onClick={async () => {
            await fetch("/api/logout", { method: "POST" });
            router.push("/login");
          }}
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
