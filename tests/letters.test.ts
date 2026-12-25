import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { companyView } from "@/lib/db/deals";
import { recordOutreach, setOutcome } from "@/lib/db/outreach";
import { relatedCompanies } from "@/lib/db/related";
import { draftMessage, mailto } from "@/lib/outreach";
import { memoryDb } from "./fixtures/db";

let db: Db;
const company = (id: string, o: { phone?: string; address?: string; holders?: string[]; since?: string; state?: string; city?: string } = {}) =>
  db
    .query(`INSERT INTO companies (id, display_name, name_norm, hq_state, hq_city, zip, address, phone) VALUES ($1,$1,$1,$2,$3,'99201',$4,$5)`, [id, o.state ?? "WA", o.city ?? "SPOKANE", o.address ?? null, o.phone ?? null])
    .then(() => db.query(`INSERT INTO market_members (market, company_id, holders, license_count, started_on) VALUES ('wa-plumbing',$1,$2::jsonb,1,$3)`, [id, JSON.stringify(o.holders ?? []), o.since ?? null]));
beforeEach(async () => {
  db = await memoryDb();
  await db.query(`INSERT INTO users (id, email, name, role, password_hash) VALUES ('u','u@x.co','Uma','member','x')`);
});

describe("first letters", () => {
  const base = { company: "Alder Plumbing", city: "Spokane", formed_on: null, markets: [{ market: "wa-plumbing", since: "1988-05-02" }], contact: null, sender: "Uma Lee" };
  it("use only what the records say, and offer a way out", () => {
    const { subject, body } = draftMessage(base);
    expect(subject).toBe("A question about Alder Plumbing");
    expect(body).toContain("Dear owner of Alder Plumbing,");
    expect(body).toContain("a plumbing business around Spokane, Washington");
    expect(body).toContain("go back to 1988");
    expect(body).toContain("I will not write again");
    expect(body).not.toMatch(/signal|retire|null|undefined/);
  });
  it("do not guess which trade a firm licensed in several is known for", () => {
    const { body } = draftMessage({ ...base, markets: [{ market: "wa-electrical", since: "2015-01-08" }, { market: "wa-plumbing", since: "1983-03-27" }] });
    expect(body).toContain("a contracting business around");
    expect(body).toContain("go back to 1983");
  });
  it("leave out what is not known", () => {
    const { body } = draftMessage({ ...base, city: null, markets: [], contact: "Kim Alder" });
    expect(body).toContain("Dear Kim Alder,");
    expect(body).toContain("buy a business. I came across Alder Plumbing in the state's public records.");
  });
  it("open in an email app with the text intact", () => {
    const u = new URL(mailto("kim+a@alder.co", "Q & A", "One\n\nTwo?"));
    expect(decodeURIComponent(u.pathname)).toBe("kim+a@alder.co");
    expect(u.searchParams.get("subject")).toBe("Q & A");
    expect(u.searchParams.get("body")).toBe("One\r\n\r\nTwo?");
  });
});

describe("tracking what was sent", () => {
  const msg = { channel: "email" as const, subject: "s", body: "b" };
  const deal = async () => (await companyView(db, "a"))!.shortlist as Record<string, unknown>;
  it("moves the company on, reminds, and stops after a refusal", async () => {
    await company("a");
    const first = (await recordOutreach(db, "a", "u", msg))!;
    expect(await deal()).toMatchObject({ stage: "contacted", owner_id: "u", next_step: "Follow up if there is no reply" });
    await setOutcome(db, first, "replied");
    expect(await deal()).toMatchObject({ stage: "contacted", next_step: "Answer their reply" });
    await setOutcome(db, first, "declined");
    expect(await deal()).toMatchObject({ stage: "passed", next_step: null, due_on: null });
    expect(await recordOutreach(db, "a", "u", msg)).toBeNull();
    await setOutcome(db, first, null);
    expect(await recordOutreach(db, "a", "u", msg)).toBeTruthy();
    expect((await companyView(db, "a"))!.outreach).toHaveLength(2);
  });
  it("keeps a later stage and a next step someone wrote", async () => {
    await company("a");
    await db.query(`INSERT INTO shortlist (company_id, stage, next_step, due_on) VALUES ('a','in_talks','Call Friday','2027-01-08')`);
    await recordOutreach(db, "a", "u", msg);
    expect(await deal()).toMatchObject({ stage: "in_talks", next_step: "Call Friday", due_on: "2027-01-08" });
  });
});

describe("related companies", () => {
  it("links firms by phone, address and license holder, and says how", async () => {
    await company("a", { phone: "5095550100", address: "1 MAIN ST", holders: ["ALDER, KIM"] });
    await company("b", { phone: "5095550100", address: "1 MAIN ST" });
    await company("c", { holders: ["ALDER, KIM"] });
    await company("d", { holders: ["ALDER, KIM"], state: "OR" });
    await company("e", { holders: ["ALDER, KIMBERLY"] });
    const { linked } = (await relatedCompanies(db, "a"))!;
    expect(linked.map((l) => [l.id, l.reasons])).toEqual([["b", ["Same phone number", "Same address"]], ["c", ["ALDER, KIM"]]]);
  });
  it("ignores a detail shared by many firms", async () => {
    for (const id of ["a", "b", "c", "d", "e", "f", "g"]) await company(id, { address: "PO BOX 1" });
    expect((await relatedCompanies(db, "a"))!.linked).toEqual([]);
  });
  it("puts the closest in age first, in the same area only", async () => {
    await company("a", { since: "1990-01-01" });
    await company("far", { since: "2020-01-01" });
    await company("near", { since: "1991-01-01" });
    await company("elsewhere", { since: "1990-01-01", city: "YAKIMA" });
    expect((await relatedCompanies(db, "a"))!.similar.map((s) => s.id)).toEqual(["near", "far"]);
    expect(await relatedCompanies(db, "nobody")).toBeNull();
  });
});
