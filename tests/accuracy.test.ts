import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreWebsites, type WebsiteCase } from "@/lib/market/website-benchmark";
import { judgeHomepage, otherOwner } from "@/lib/market/websites";
import { textNamesCompany } from "@/lib/text";
import { memoryDb } from "./fixtures/db";

const cases = JSON.parse(readFileSync("benchmark/websites.json", "utf8")) as WebsiteCase[];

describe("website matching on real homepages", () => {
  // Raise these when the rule gets better. Lowering one means a change made the app worse at finding companies' sites.
  it("does not get worse from names and places alone", () => {
    const s = scoreWebsites(cases, false);
    expect(s.wrong.length).toBeLessThanOrEqual(12);
    expect(s.missed.length).toBeLessThanOrEqual(21);
  });
  it("does not get worse with license and phone numbers", () => {
    const s = scoreWebsites(cases, true);
    expect(s.wrong.length).toBeLessThanOrEqual(5);
    expect(s.missed.length).toBe(0);
  });
});

describe("numbers on a homepage", () => {
  const co = { display_name: "Granite Air LLC", county: "TRAVIS", hq_city: null, phone: "5125550100", licenses: ["00012345"] };
  const page = (s: string) => `${s} ${"We fix things around the house. ".repeat(10)}`;
  it("settles whose page it is", () => {
    expect(judgeHomepage(page("Call us. TACLA12345C"), "https://x.com/", co)).toEqual({ ok: true, reason: "homepage shows the company's own license number" });
    expect(judgeHomepage(page("Call (512) 555-0100"), "https://x.com/", co).ok).toBe(true);
    expect(judgeHomepage(page("Granite Air LLC, HVAC in Texas. TACLB99999E"), "https://graniteair.com/", co).reason).toMatch(/another contractor/);
    expect(judgeHomepage(page("Order 95125550100 and TACLA123456C"), "https://x.com/", co).ok).toBe(false);
  });
  it("finds the other company on record that a page belongs to", async () => {
    const db = await memoryDb();
    await db.query(`INSERT INTO companies (id, display_name, name_norm, phone) VALUES ('c_a','Peninsula Electric','peninsula electric','3605550111'),('c_b','North Peninsula Electric','north peninsula electric',null)`);
    await db.query(`INSERT INTO market_members (market, company_id, licenses, holders, classes, license_count) VALUES ('wa-electrical','c_a','["PENINEC123AB"]','[]','[]',1)`);
    expect(await otherOwner(db, "Call 360-555-0111 today", "c_b")).toBe("Peninsula Electric");
    expect(await otherOwner(db, "License PENINEC123AB", "c_b")).toBe("Peninsula Electric");
    expect(await otherOwner(db, "Call 360-555-0111 today", "c_a")).toBeNull();
    expect(await otherOwner(db, "Call 360-555-0999", "c_b")).toBeNull();
  });
});

it("reads a name through different spacing, but not inside another word", () => {
  expect(textNamesCompany("e.s.h. electric houston", ["ESH Electric LLC"])).toBe(true);
  expect(textNamesCompany("welcome to gold sun electric", ["Goldsun Electric"])).toBe(true);
  expect(textNamesCompany("fresh electric", ["ESH Electric LLC"])).toBe(false);
});
