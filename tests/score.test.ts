import { describe, expect, it } from "vitest";
import { scoreCompany } from "@/lib/score";
import { ACME, criteria, fact, fin, page, pagesMap } from "./fixtures/builders";

const own = page({ id: "p1", text: "own site" });
const news = page({ id: "p2", url: "https://news.example.com/a", registrable_domain: "example.com", text: "news" });
const third = page({ id: "p3", url: "https://www.bbb.org/x", registrable_domain: "bbb.org", text: "bbb" });
const pages = pagesMap(own, news, third);

describe("scoreCompany", () => {
  it("an unverified figure in range adds 0 size points", () => {
    const r = scoreCompany({
      company: ACME,
      facts: [],
      financial: [fin({ verification_status: "unverified", verification_reason: "quote_not_found" })],
      pages,
      criteria: criteria(),
    });
    const size = r.parts.find((p) => p.key === "size")!;
    expect(size.points).toBe(0);
    expect(size.reason).toMatch(/failed verification/);
    expect(r.group).toBe("needs_checking");
  });

  it("unverified about-facts add zero to industry, location, evidence and ownership", () => {
    const facts = [
      fact({ field: "service", quote: "HVAC installation", verification_status: "unverified", verification_reason: "quote_not_found" }),
      fact({ field: "hq_address", value: "1 Main St, Dayton, OH 45402", verification_status: "unverified" }),
      fact({ field: "ownership", ownership_type: "independent", verification_status: "unverified" }),
    ];
    const r = scoreCompany({ company: ACME, facts, financial: [], pages, criteria: criteria() });
    const pts = Object.fromEntries(r.parts.map((p) => [p.key, p.points]));
    expect(pts).toMatchObject({ industry: 0, location: 0, evidence: 0, ownership: 5 }); // unknown -> neutral
  });

  it("scores industry, location, evidence and ownership from verified facts", () => {
    const facts = [
      fact({ field: "service", quote: "We install heating and cooling systems", page_id: "p1" }),
      fact({ field: "hq_address", value: "1 Main St, Dayton, OH 45402", quote: "1 Main St, Dayton, OH 45402", page_id: "p1" }),
      fact({ field: "ownership", ownership_type: "independent", quote: "family-owned since 1982", page_id: "p1" }),
      fact({ field: "description", quote: "Acme Heating & Air serves Dayton", page_id: "p2" }),
      fact({ field: "phone", quote: "(937) 555-0100", page_id: "p3" }),
    ];
    const r = scoreCompany({ company: ACME, facts, financial: [fin({})], pages, criteria: criteria() });
    const pts = Object.fromEntries(r.parts.map((p) => [p.key, p.points]));
    expect(pts).toEqual({ size: 35, industry: 25, location: 15, evidence: 15, ownership: 10 });
    expect(r.total).toBe(100);
    expect(r.missing).toEqual([]);
  });

  it("adjacent keywords earn 12 industry points", () => {
    const r = scoreCompany({
      company: ACME,
      facts: [fact({ field: "service", quote: "Residential plumbing repair" })],
      financial: [],
      pages,
      criteria: criteria(),
    });
    expect(r.parts.find((p) => p.key === "industry")!.points).toBe(12);
  });

  it("industry only counts quotes from the company's own site", () => {
    const r = scoreCompany({
      company: ACME,
      facts: [fact({ field: "service", quote: "HVAC services", page_id: "p2" })],
      financial: [],
      pages,
      criteria: criteria(),
    });
    expect(r.parts.find((p) => p.key === "industry")!.points).toBe(0);
  });

  it("a PE-backed company stays in the main groups unless PE-backed is set to exclude", () => {
    const facts = [fact({ field: "ownership", ownership_type: "pe_backed", quote: "a portfolio company of Example Capital" })];
    const base = scoreCompany({ company: ACME, facts, financial: [fin({})], pages, criteria: criteria() });
    expect(base.group).toBe("confirmed");
    expect(base.parts.find((p) => p.key === "ownership")!.points).toBe(5);

    const c = criteria();
    c.ownership.pe_backed = "exclude";
    const excluded = scoreCompany({ company: ACME, facts, financial: [fin({})], pages, criteria: c });
    expect(excluded.group).toBe("outside");
  });

  it("HQ outside a required geography is outside criteria; unknown location is not", () => {
    const c = criteria({ geography: { description: "Texas", country: "US", states: ["TX"] }, geography_required: true });
    const outside = scoreCompany({
      company: ACME,
      facts: [fact({ field: "hq_address", value: "1 Main St, Dayton, OH 45402", quote: "1 Main St, Dayton, OH 45402" })],
      financial: [],
      pages,
      criteria: c,
    });
    expect(outside.group).toBe("outside");
    const unknown = scoreCompany({ company: ACME, facts: [], financial: [], pages, criteria: c });
    expect(unknown.group).toBe("needs_checking");
  });

  it("explains a zero size score when only revenue exists for an EBITDA thesis", () => {
    const r = scoreCompany({
      company: ACME,
      facts: [],
      financial: [fin({ metric: "revenue", value_low: 18e6, value_high: 18e6, fiscal_year: 2024 })],
      pages,
      criteria: criteria(),
    });
    expect(r.parts[0].reason).toMatch(/no EBITDA figure found.*Revenue of \$18M \(2024, company site\) is not used because no margin benchmark exists/);
  });

  it("missing[] is sorted by points at stake", () => {
    const r = scoreCompany({ company: ACME, facts: [], financial: [], pages, criteria: criteria() });
    const stakes = r.missing.map((m) => m.points_at_stake);
    expect(stakes).toEqual([...stakes].sort((a, b) => b - a));
    expect(r.missing[0].part).toBe("size");
  });
});
