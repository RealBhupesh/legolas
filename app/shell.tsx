"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { APP_NAME } from "@/lib/brand";
import { prefetch, useApi } from "./api-client";
import { Icon, Logo, type IconName } from "./icons";
import { ago } from "./ui";

const loadPalette = () => import("./command");
const CommandPalette = dynamic(loadPalette, { ssr: false });

export type Me = { id: string; email: string; name: string; role: "admin" | "member" };
export type RunListItem = { id: string; thesis_text: string; status: string; stop_reason: string | null; created_at: string; companies: number; working: boolean; started_by: string | null };

export function RunDot({ run }: { run: Pick<RunListItem, "status" | "working"> }) {
  const color = run.working ? "var(--accent)" : run.status === "failed" ? "var(--bad)" : run.status === "limited" || run.status === "partial" ? "var(--warn)" : "var(--rule-strong)";
  return <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${run.working ? "live" : ""}`} style={{ background: color }} />;
}

const NAV: Array<{ href: string; label: string; icon: IconName; api: string; admin?: boolean }> = [
  { href: "/", label: "New search", icon: "plus", api: "/api/runs" },
  { href: "/market", label: "Market", icon: "market", api: "/api/market?kind=business" },
  { href: "/lists", label: "Lists", icon: "list", api: "/api/lists" },
  { href: "/shortlist", label: "Pipeline", icon: "pipeline", api: "/api/shortlist" },
  { href: "/updates", label: "Updates", icon: "bell", api: "/api/updates" },
  { href: "/admin", label: "Admin", icon: "admin", api: "/api/users", admin: true },
];

export type Theme = "system" | "light" | "dark";
export function setTheme(t: Theme) {
  try {
    if (t === "system") localStorage.removeItem("theme");
    else localStorage.theme = t;
  } catch {
    // Private windows can refuse storage; the theme still applies to this page.
  }
  if (t === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

/** The session cookie is httpOnly, so signing out is a request; the full reload also clears cached data. */
export async function signOut() {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  window.location.href = "/login";
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path === "/login" || path === "/reset") return <>{children}</>;
  return <SignedInShell path={path}>{children}</SignedInShell>;
}

function SignedInShell({ path, children }: { path: string; children: React.ReactNode }) {
  const [menu, setMenu] = useState(false);
  const [palette, setPalette] = useState(false);
  const { data: me } = useApi<{ user: Me; demo: "open" | "readonly" | null }>("/api/me");
  const { data: runData } = useApi<{ runs: RunListItem[] }>("/api/runs");
  const working = runData?.runs.some((r) => r.working);
  useApi("/api/runs", { pollMs: working ? 8000 : null });
  const user = me?.user;

  useEffect(() => setMenu(false), [path]);
  // Fetched once the page has settled, so the first ⌘K opens at once.
  useEffect(() => {
    const t = setTimeout(loadPalette, 1200);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((o) => !o);
      } else if (e.key === "Escape") setMenu(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="lg:pl-60 print:pl-0">
      <a href="#main" className="btn sr-only z-50 focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
        Skip to content
      </a>
      <div className="rule sticky top-0 z-20 flex items-center gap-2 border-b px-3 py-2 lg:hidden print:hidden" style={{ background: "var(--side)" }}>
        <button className="icon-btn" aria-label="Open menu" aria-expanded={menu} onClick={() => setMenu(true)}>
          <Icon name="menu" />
        </button>
        <span className="font-semibold">{APP_NAME}</span>
        <button className="icon-btn ml-auto" aria-label="Search" onClick={() => setPalette(true)}>
          <Icon name="search" />
        </button>
      </div>
      {menu && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setMenu(false)} />}

      <aside
        className={`rule fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r px-2.5 py-3 transition-transform print:hidden lg:visible lg:translate-x-0 ${menu ? "" : "invisible -translate-x-full"}`}
        style={{ background: "var(--side)" }}
      >
        <Link href="/" className="mb-3 flex items-center gap-2 px-1.5 py-1 font-semibold tracking-tight hover:no-underline" style={{ color: "var(--ink)" }}>
          <Logo />
          {APP_NAME}
        </Link>
        <button className="btn mb-3 w-full !justify-start font-normal" style={{ color: "var(--muted)" }} onClick={() => setPalette(true)}>
          <Icon name="search" size={14} />
          Search
          <kbd className="ml-auto">⌘K</kbd>
        </button>
        <nav aria-label="Main" className="space-y-0.5">
          {NAV.filter((n) => !n.admin || user?.role === "admin").map((n) => (
            <Link
              key={n.href}
              href={n.href}
              className="side-link"
              aria-current={(n.href === "/" ? path === "/" : path.startsWith(n.href)) ? "page" : undefined}
              onPointerEnter={() => prefetch(n.api)}
              onFocus={() => prefetch(n.api)}
            >
              <Icon name={n.icon} />
              {n.label}
            </Link>
          ))}
        </nav>

        <div className="muted mt-6 px-2.5 pb-1 text-xs font-medium">Recent runs</div>
        <nav aria-label="Recent runs" className="-mx-1 min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1">
          {runData?.runs.length === 0 && <p className="muted px-2 text-xs">Your searches show up here.</p>}
          {runData?.runs.map((r) => (
            <Link
              key={r.id}
              href={`/runs/${r.id}`}
              className="side-link"
              title={`${r.thesis_text}\n${ago(r.created_at)}, ${r.companies} companies`}
              aria-current={path === `/runs/${r.id}` ? "page" : undefined}
              onPointerEnter={() => prefetch(`/api/runs/${r.id}`)}
              onFocus={() => prefetch(`/api/runs/${r.id}`)}
            >
              <RunDot run={r} />
              <span className="truncate font-normal">{r.thesis_text}</span>
            </Link>
          ))}
        </nav>

        <div className="rule mt-2 flex items-center gap-2 border-t pt-3">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold" style={{ background: "var(--accent-bg)", color: "var(--accent)" }}>
            {(user?.name || user?.email || " ")[0].toUpperCase()}
          </span>
          <Link href="/account" className="min-w-0 flex-1 truncate text-[13px]" style={{ color: "var(--ink)" }} title={`${user?.email ?? ""}: your account`}>
            {user?.name || user?.email}
          </Link>
          <ThemeButton />
          <button className="icon-btn" aria-label="Sign out" title="Sign out" onClick={signOut}>
            <Icon name="out" />
          </button>
        </div>
      </aside>

      <main id="main" className="mx-auto max-w-[1240px] px-4 pb-20 pt-6 sm:px-8 lg:pt-8">
        {me?.demo && (
          <p className="mb-6 rounded-lg px-3 py-2 text-[13px]" style={{ background: "var(--accent-bg)" }}>
            <span className="font-medium">Demo.</span> Every company, person and figure here is made up.{me.demo === "readonly" && " Changes are switched off."}{" "}
            <a href="https://github.com/RealBhupesh/legolas">Run your own copy</a> to use real data.
          </p>
        )}
        {children}
      </main>
      {palette && <CommandPalette onClose={() => setPalette(false)} isAdmin={user?.role === "admin"} />}
    </div>
  );
}

const THEMES: Array<{ key: Theme; icon: IconName; label: string }> = [
  { key: "system", icon: "screen", label: "Match the system" },
  { key: "light", icon: "sun", label: "Light" },
  { key: "dark", icon: "moon", label: "Dark" },
];

function ThemeButton() {
  const [theme, set] = useState<Theme>("system");
  useEffect(() => set((document.documentElement.dataset.theme as Theme) || "system"), []);
  const i = THEMES.findIndex((t) => t.key === theme);
  const next = THEMES[(i + 1) % THEMES.length];
  return (
    <button className="icon-btn" aria-label={`Theme: ${THEMES[i].label}. Switch to ${next.label}`} title={`Theme: ${THEMES[i].label}`} onClick={() => (setTheme(next.key), set(next.key))}>
      <Icon name={THEMES[i].icon} />
    </button>
  );
}
