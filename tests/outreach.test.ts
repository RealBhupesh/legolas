import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crmState, pushPipeline } from "@/lib/crm/hubspot";
import { companyNote } from "@/lib/crm/summary";
import type { Db } from "@/lib/db";
import * as deals from "@/lib/db/deals";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { buildContent, emailMessage, slackText } from "@/lib/weekly";

let db: Db;
beforeEach(async () => {
  const pg = new PGlite();
  await pg.waitReady;
  db = { query: async (sql, params) => ({ rows: (await pg.query(sql, params as unknown[])).rows as never[] }), exec: async (sql) => void (await pg.exec(sql)) };
  await db.exec(SCHEMA_SQL);
  await db.query(`INSERT INTO users (id, email, name, role, password_hash) VALUES ('u1','a@x.co','Ann','member','x')`);
  await db.query(
    `INSERT INTO companies (id, display_name, name_norm, primary_domain, hq_city, hq_state, phone) VALUES
     ('a','Alpha Air','alpha air','alpha.com','Waco','TX','2545550100'), ('b','Bravo <Air>','bravo air',NULL,'Hico','TX',NULL), ('c','Passed Co','passed',NULL,NULL,NULL,NULL)`,
  );
  await db.query(`INSERT INTO size_estimates (company_id, method, confidence, revenue_low, revenue_high, detail) VALUES ('a','ppp','payroll record',2000000,3000000,'{}')`);
  await db.query(`INSERT INTO shortlist (company_id, added_at, stage) VALUES ('a','2026-01-01','new'), ('b','2026-01-02','contacted'), ('c','2026-01-03','passed')`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("contacts and next steps", () => {
  it("stores contacts with the company and says which company a deleted one was at", async () => {
    const id = await deals.addContact(db, "a", "u1", { name: "Jo Hopper", title: "Owner", email: "" });
    expect((await deals.companyView(db, "a"))!.contacts).toEqual([{ id, name: "Jo Hopper", title: "Owner", email: null, phone: null }]);
    expect(await deals.deleteContact(db, id)).toBe("a");
    expect(await deals.deleteContact(db, id)).toBeNull();
  });

  it("changes a next step without touching stage or owner, and null clears it", async () => {
    await deals.updateShortlist(db, "b", { owner_id: "u1", next_step: "Call", due_on: "2026-05-10" });
    await deals.updateShortlist(db, "b", { stage: "in_talks" });
    const find = async () => (await deals.shortlistView(db)).find((r) => (r as { company_id: string }).company_id === "b");
    expect(await find()).toMatchObject({ stage: "in_talks", owner_id: "u1", next_step: "Call", due_on: "2026-05-10" });
    await deals.updateShortlist(db, "b", { next_step: null, due_on: null });
    expect(await find()).toMatchObject({ stage: "in_talks", next_step: null, due_on: null });
  });

  it("puts overdue steps and this week's steps in the weekly update", async () => {
    await deals.updateShortlist(db, "a", { next_step: "Send letter", due_on: "2026-05-01" });
    await deals.updateShortlist(db, "b", { due_on: "2026-05-10", owner_id: "u1" });
    await deals.updateShortlist(db, "c", { next_step: "Nothing", due_on: "2026-05-01" });
    const c = await buildContent(db, new Date("2026-04-27T12:00:00Z"), new Date("2026-05-04T12:00:00Z"), null);
    expect(c.due).toEqual([
      { id: "a", name: "Alpha Air", step: "Send letter", due_on: "2026-05-01", owner: null },
      { id: "b", name: "Bravo <Air>", step: "Follow up", due_on: "2026-05-10", owner: "Ann" },
    ]);
    expect(emailMessage(c, null).subject).toContain("2 next steps due");
    expect(emailMessage(c, null).html).toContain("Bravo &lt;Air&gt;</strong>: Follow up, due 10 May (Ann)");
    expect(slackText(c, "https://l.example")).toContain("|Alpha Air>: Send letter, due 1 May");
    // One due the week after is left for that week's update.
    await deals.updateShortlist(db, "b", { due_on: "2026-05-11" });
    expect((await buildContent(db, new Date("2026-04-27T12:00:00Z"), new Date("2026-05-04T12:00:00Z"), null)).due).toHaveLength(1);
  });
});

describe("sending to HubSpot", () => {
  type Call = { path: string; body: { properties?: Record<string, string>; associations?: unknown; filterGroups?: Array<{ filters: Array<{ propertyName: string; value: string }> }> } };
  let calls: Call[];
  /** A stand-in that already holds the records in `existing`, keyed by the value searched for. */
  function fake(existing: Record<string, string> = {}, respond?: (c: Call, n: number) => Response | undefined) {
    calls = [];
    let next = 1;
    vi.stubEnv("HUBSPOT_ACCESS_TOKEN", "test-token");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-token");
      const c = { path: url.replace("https://api.hubapi.com/crm/v3/objects", ""), body: JSON.parse(init.body as string) };
      calls.push(c);
      const special = respond?.(c, calls.length);
      if (special) return special;
      if (!c.path.endsWith("/search")) return Response.json({ id: `new${next++}` }, { status: 201 });
      const hit = existing[c.body.filterGroups![0].filters[0].value];
      return Response.json({ total: hit ? 1 : 0, results: hit ? [{ id: hit }] : [] });
    });
  }
  const push = () => pushPipeline(db, async () => {});
  const made = (kind: string) => calls.filter((c) => c.path === `/${kind}`).map((c) => c.body.properties);

  it("adds active companies with their contacts and a note, and sends nothing twice", async () => {
    fake();
    await deals.addContact(db, "a", "u1", { name: "Jo Ann Hopper", title: "Owner", email: "jo@alpha.com" });
    expect(await push()).toMatchObject({ companies_added: 2, companies_found: 0, contacts_added: 1, failed: 0, error: null });
    expect(made("companies")).toEqual([
      { name: "Alpha Air", domain: "alpha.com", phone: "2545550100", city: "Waco", state: "TX" },
      { name: "Bravo <Air>", city: "Hico", state: "TX" },
    ]);
    expect(made("contacts")).toEqual([{ firstname: "Jo", lastname: "Ann Hopper", email: "jo@alpha.com", jobtitle: "Owner" }]);
    expect(calls.find((c) => c.path === "/notes")!.body.associations).toEqual([{ to: { id: "new1" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 190 }] }]);
    calls = [];
    expect(await push()).toMatchObject({ companies_added: 0, contacts_added: 0 });
    expect(calls).toEqual([]);
    expect(await crmState(db)).toMatchObject({ configured: true, working: false, last: { failed: 0 } });
  });

  it("links records HubSpot already has instead of creating or changing them", async () => {
    fake({ "alpha.com": "77", "jo@alpha.com": "88" });
    await deals.addContact(db, "a", "u1", { name: "Jo", email: "jo@alpha.com" });
    expect(await push()).toMatchObject({ companies_found: 1, companies_added: 1, contacts_found: 1, contacts_added: 0 });
    expect(made("contacts")).toEqual([]);
    expect(made("companies")).toHaveLength(1);
  });

  it("waits when it is asked to slow down", async () => {
    fake({}, (_, n) => (n <= 2 ? Response.json({}, { status: 429 }) : undefined));
    expect(await push()).toMatchObject({ companies_added: 2, error: null });
  });

  it("stops on a refused token, keeps the token out of the message, and carries on after one bad record", async () => {
    fake({}, () => Response.json({ message: "nope test-token" }, { status: 401 }));
    const r = await push();
    expect(r).toMatchObject({ failed: 1, error: "HubSpot refused the access token. Check HUBSPOT_ACCESS_TOKEN." });
    expect(calls).toHaveLength(1);
    fake({}, (c) => (c.body.properties?.name === "Alpha Air" ? Response.json({ message: "Property values were not valid" }, { status: 400 }) : undefined));
    expect(await push()).toMatchObject({ failed: 1, companies_added: 1, error: "Alpha Air: HubSpot said: Property values were not valid" });
  });

  it("labels the size as an estimate and escapes the note", () => {
    const text = companyNote({ revenue_low: 2e6, revenue_high: 3e6, signals: [{ text: "One <holder>" }], holders: null })!;
    expect(text).toContain("This is an estimate");
    expect(text).toContain("One &lt;holder&gt;");
    expect(companyNote({ revenue_low: null, revenue_high: null, signals: [], holders: null })).toBeNull();
  });
});
