"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { titleCase } from "@/lib/events";
import { CHANNELS, draftMessage, mailto, type Channel, type Outcome, type OutreachRow } from "@/lib/outreach";
import { invalidate, send } from "../../api-client";
import { ErrorNote, fmtDate, Tabs } from "../../ui";

interface Props {
  company: { id: string; display_name: string; hq_city: string | null; hq_state: string | null; address: string | null; zip: string | null; formed_on: string | null; markets: Array<{ market: string; since: string | null }> };
  contacts: Array<{ id: string; name: string; email: string | null }>;
  outreach: OutreachRow[];
  sender: string;
}

const refresh = (id: string) => invalidate(`/api/companies/${encodeURIComponent(id)}`, "/api/shortlist");

/** Write a first message to the owner. People send it themselves, then mark it as sent. */
export function Outreach(p: Props) {
  const [open, setOpen] = useState(false);
  const declined = p.outreach.find((o) => o.outcome === "declined");
  return (
    <section className="mb-8 text-[13px] print:hidden">
      <h2 className="mb-3">Outreach</h2>
      {declined ? (
        <p>They asked not to be contacted again on {fmtDate(declined.outcome_at)}.</p>
      ) : (
        <button className="btn" onClick={() => setOpen(true)}>
          {p.outreach.length ? "Write again" : "Write to the owner"}
        </button>
      )}
      {open && <Composer {...p} close={() => setOpen(false)} />}
    </section>
  );
}

function Composer({ company: c, contacts, sender, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [channel, setChannel] = useState<Channel>("email");
  const [contactId, setContactId] = useState(contacts[0]?.id ?? "");
  const contact = contacts.find((x) => x.id === contactId) ?? null;
  const fresh = (name: string | null) => draftMessage({ company: c.display_name, city: c.hq_city && titleCase(c.hq_city), formed_on: c.formed_on, markets: c.markets, contact: name, sender });
  const [draft, setDraft] = useState(() => fresh(contact?.name ?? null));
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => dialog.current?.showModal(), []);

  function choose(id: string) {
    setContactId(id);
    if (!edited) setDraft(fresh(contacts.find((x) => x.id === id)?.name ?? null));
  }
  function edit(change: Partial<typeof draft>) {
    setEdited(true);
    setDraft({ ...draft, ...change });
  }
  async function sent() {
    setBusy(true);
    setError(null);
    try {
      await send("POST", `/api/companies/${encodeURIComponent(c.id)}/outreach`, { channel, to_name: contact?.name, ...draft });
      refresh(c.id);
      close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const lines = [contact?.name ?? "The owner", c.display_name, c.address && titleCase(c.address), [c.hq_city && titleCase(c.hq_city), c.hq_state, c.zip].filter(Boolean).join(" ")].filter(Boolean);

  return (
    <dialog ref={dialog} aria-label={`Write to ${c.display_name}`} className="pop m-auto w-[min(640px,calc(100vw-24px))] p-5 backdrop:bg-black/40" style={{ color: "var(--ink)" }} onClose={close}>
      <h2 className="mb-1">Write to {c.display_name}</h2>
      <p className="muted mb-4 text-[13px]">A draft from public records. Read it and make it yours. Legolas doesn&apos;t send it.</p>
      <Tabs tabs={CHANNELS.map((key) => ({ key, label: key === "email" ? "Email" : "Letter" }))} value={channel} onChange={setChannel} />
      <div className="mt-4 space-y-3 text-[13px]">
        <label className="block">
          <span className="muted mb-1 block">To</span>
          <select className="input w-full" value={contactId} onChange={(e) => choose(e.target.value)}>
            {contacts.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {channel === "email" ? (x.email ? ` (${x.email})` : " (no email saved)") : ""}
              </option>
            ))}
            <option value="">The owner{channel === "email" ? " (add the address in your email app)" : ""}</option>
          </select>
        </label>
        {channel === "email" && (
          <label className="block">
            <span className="muted mb-1 block">Subject</span>
            <input className="input w-full" maxLength={300} value={draft.subject} onChange={(e) => edit({ subject: e.target.value })} />
          </label>
        )}
        <label className="block">
          <span className="muted mb-1 block">Message</span>
          <textarea className="input block h-72 w-full resize-y leading-relaxed" maxLength={10_000} value={draft.body} onChange={(e) => edit({ body: e.target.value })} />
        </label>
      </div>
      {error && (
        <div className="mt-3">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {channel === "email" ? (
          <a className="btn btn-primary" href={mailto(contact?.email ?? null, draft.subject, draft.body)}>
            Open in email app
          </a>
        ) : (
          <button className="btn btn-primary" onClick={() => window.print()}>
            Print letter
          </button>
        )}
        <button className="btn" disabled={busy || !draft.body.trim()} onClick={sent}>
          {busy ? "Saving…" : "I sent it"}
        </button>
        <button className="btn btn-ghost ml-auto" onClick={close}>
          Cancel
        </button>
      </div>
      {channel === "letter" &&
        createPortal(
          <div className="print-letter">
            <p>{new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</p>
            <p>{lines.join("\n")}</p>
            <p>{draft.body}</p>
          </div>,
          document.body,
        )}
    </dialog>
  );
}

export function OutreachItem({ companyId, item, onError }: { companyId: string; item: OutreachRow; onError: (m: string) => void }) {
  const set = (outcome: Outcome | null) => {
    send("PATCH", `/api/outreach/${item.id}`, { outcome }).then(
      () => refresh(companyId),
      (e: Error) => onError(e.message),
    );
  };
  return (
    <>
      <details>
        <summary className="cursor-pointer">Sent by {item.sent_by}</summary>
        <div className="mt-1 whitespace-pre-wrap">{item.body}</div>
      </details>
      <div className="mt-1 flex flex-wrap gap-3 print:hidden">
        {item.outcome ? (
          <>
            <span style={{ color: "var(--ink)" }}>
              {item.outcome === "replied" ? "They replied" : "Not interested"}, {fmtDate(item.outcome_at)}
            </span>
            <button className="hover:underline" onClick={() => set(null)}>
              Undo
            </button>
          </>
        ) : (
          <>
            <button className="hover:underline" onClick={() => set("replied")}>
              They replied
            </button>
            <button className="hover:underline" onClick={() => set("declined")}>
              Not interested
            </button>
          </>
        )}
      </div>
    </>
  );
}
