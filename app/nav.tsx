"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

export function Nav() {
  const path = usePathname();
  const router = useRouter();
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
      <div className="mx-auto flex max-w-[1400px] items-center gap-4 px-4 py-2">
        <span className="font-semibold">Deal Discovery</span>
        <nav className="flex gap-1">
          {item("/", "Search")}
          {item("/shortlist", "Shortlist")}
        </nav>
        <button
          className="btn ml-auto"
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
