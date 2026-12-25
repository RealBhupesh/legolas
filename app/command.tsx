"use client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApi } from "./api-client";
import { Icon, type IconName } from "./icons";
import { setTheme, signOut } from "./shell";
import { titleCase } from "./ui";

interface Hits {
  companies: Array<{ id: string; display_name: string; primary_domain: string | null; county: string | null; hq_city: string | null; hq_state: string | null }>;
  runs: Array<{ id: string; thesis_text: string }>;
}
interface Item {
  id: string;
  group: string;
  icon: IconName;
  label: string;
  hint?: string;
  go: () => void;
}

/** ⌘K: jump to any page, company or run, or start a search from what was typed. */
export default function CommandPalette({ onClose, isAdmin }: { onClose: () => void; isAdmin: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [active, setActive] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 120);
    return () => clearTimeout(t);
  }, [q]);
  const { data } = useApi<Hits>(term.length >= 2 ? `/api/search?q=${encodeURIComponent(term)}` : null, { keep: true });
  const hits = q.trim().length >= 2 ? data : undefined;

  const items = useMemo<Item[]>(() => {
    const to = (href: string) => () => router.push(href);
    const pages: Item[] = [
      { id: "new", group: "Go to", icon: "plus", label: "New search", go: to("/") },
      { id: "market", group: "Go to", icon: "market", label: "Market", go: to("/market") },
      { id: "pipeline", group: "Go to", icon: "pipeline", label: "Pipeline", go: to("/shortlist") },
      { id: "updates", group: "Go to", icon: "bell", label: "Updates", go: to("/updates") },
      ...(isAdmin ? [{ id: "admin", group: "Go to", icon: "admin" as const, label: "Admin", go: to("/admin") }] : []),
      { id: "light", group: "Actions", icon: "sun", label: "Use the light theme", go: () => setTheme("light") },
      { id: "dark", group: "Actions", icon: "moon", label: "Use the dark theme", go: () => setTheme("dark") },
      { id: "out", group: "Actions", icon: "out", label: "Sign out", go: signOut },
    ];
    const text = q.trim().toLowerCase();
    const out = pages.filter((p) => p.label.toLowerCase().includes(text));
    for (const c of hits?.companies ?? [])
      out.push({
        id: c.id,
        group: "Companies",
        icon: "market",
        label: c.display_name,
        hint: c.primary_domain ?? ([c.hq_city, c.county ? `${titleCase(c.county)} County` : c.hq_state].filter(Boolean).join(", ") || undefined),
        go: to(`/companies/${c.id}`),
      });
    for (const r of hits?.runs ?? []) out.push({ id: r.id, group: "Runs", icon: "search", label: r.thesis_text, go: to(`/runs/${r.id}`) });
    if (text.length >= 5) out.push({ id: "search", group: "Search the web", icon: "up", label: `Find companies: “${q.trim()}”`, go: to(`/?thesis=${encodeURIComponent(q.trim())}`) });
    return out;
  }, [q, hits, isAdmin, router]);

  useEffect(() => setActive(0), [q]);
  const at = Math.min(active, items.length - 1);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const pick = (i: Item) => {
    onClose();
    i.go();
  };

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
      className="pop mx-auto mt-[12vh] w-[min(620px,calc(100vw-24px))] overflow-hidden p-0 backdrop:bg-black/30"
      style={{ color: "var(--ink)" }}
      aria-label="Search"
    >
      <div className="rule flex items-center gap-2.5 border-b px-4">
        <span className="muted">
          <Icon name="search" />
        </span>
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="cmd-list"
          aria-activedescendant={items[at] ? `cmd-${items[at].id}` : undefined}
          aria-label="Search companies, runs and pages"
          className="h-12 flex-1 bg-transparent text-[15px] outline-none"
          placeholder="Search companies, runs and pages"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (items.length) setActive((at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
            } else if (e.key === "Enter" && items[at]) {
              e.preventDefault();
              pick(items[at]);
            }
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <ul id="cmd-list" ref={list} role="listbox" aria-label="Results" className="max-h-[52vh] overflow-y-auto p-2">
        {items.length === 0 && <li className="muted px-2 py-6 text-center text-[13px]">Nothing matches “{q}”.</li>}
        {items.map((i, n) => (
          <li key={i.id} role="presentation">
            {items[n - 1]?.group !== i.group && <div className="muted px-2 pb-1 pt-2 text-xs font-medium">{i.group}</div>}
            <div
              id={`cmd-${i.id}`}
              role="option"
              aria-selected={n === at}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px]"
              style={n === at ? { background: "var(--hover)" } : undefined}
              onPointerMove={(e) => (e.movementX || e.movementY) && n !== at && setActive(n)}
              onClick={() => pick(i)}
            >
              <span className="muted">
                <Icon name={i.icon} size={14} />
              </span>
              <span className="truncate">{i.label}</span>
              {i.hint && <span className="muted ml-auto shrink-0 text-xs">{i.hint}</span>}
            </div>
          </li>
        ))}
      </ul>
    </dialog>
  );
}
