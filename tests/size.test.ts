import { describe, expect, it } from "vitest";
import { keepLoan, matchLoans, splitCsvLine, type PppLoan } from "@/lib/market/ppp";
import { estimateInMetric, fitAndCheck, fitRidge, pppEstimate, type SizeSignals } from "@/lib/market/size";
import { scoreCompany } from "@/lib/score";
import { normalizeName } from "@/lib/text";
import type { EstimatedSize } from "@/lib/types";
import { ACME, criteria, fin, page, pagesMap } from "./fixtures/builders";

const loan = (p: Partial<PppLoan>): PppLoan => ({
  LoanNumber: "1",
  DateApproved: "04/28/2020",
  ProcessingMethod: "PPP",
  BorrowerName: "COOL BREEZE LLC",
  BorrowerAddress: "1 Main St",
  BorrowerCity: "Houston",
  BorrowerState: "TX",
  BorrowerZip: "77002",
  InitialApprovalAmount: "100000",
  CurrentApprovalAmount: "100000",
  PAYROLL_PROCEED: "100000",
  JobsReported: "8",
  NAICSCode: "238220",
  BusinessType: "Limited  Liability Company(LLC)",
  BusinessAgeDescription: "Existing or more than 2 years old",
  ProjectCountyName: "HARRIS",
  ForgivenessAmount: "",
  ...p,
});

describe("PPP file reading", () => {
  it("splits quoted CSV fields and reports an open quote", () => {
    expect(splitCsvLine('a,"b, c",d')).toEqual(["a", "b, c", "d"]);
    expect(splitCsvLine('a,"say ""hi""",')).toEqual(["a", 'say "hi"', ""]);
    expect(splitCsvLine('a,"unfinished')).toBeNull();
  });
  it("keeps Texas loans filed as HVAC or carrying a known name, never redacted individuals", () => {
    const known = new Set(["lee thompson"]);
    expect(keepLoan(loan({}), known)).toBe(true);
    expect(keepLoan(loan({ BorrowerState: "OK" }), known)).toBe(false);
    expect(keepLoan(loan({ BorrowerName: "LEE THOMPSON COMPANY INC", NAICSCode: "541110" }), new Set([normalizeName("Lee Thompson Company")]))).toBe(true);
    expect(keepLoan(loan({ BorrowerName: "Exemption 6" }), known)).toBe(false);
  });
});

describe("linking loans to companies", () => {
  const cos = [
    { id: "a", names: ["cool breeze"], area: "HARRIS" },
    { id: "b", names: ["cool breeze"], area: "BEXAR" },
    { id: "c", names: ["innerglow mechanical"], area: "TRAVIS" },
  ];
  it("links by exact name in the same county", () => {
    const { links } = matchLoans(cos, [loan({})]);
    expect(links.get("1")?.companyId).toBe("a");
  });
  it("links across counties only for a distinctive name held by one company", () => {
    const { links } = matchLoans(cos, [
      loan({ LoanNumber: "2", BorrowerName: "INNERGLOW MECHANICAL LLC", ProjectCountyName: "HAYS" }),
      loan({ LoanNumber: "3", ProjectCountyName: "DALLAS" }),
    ]);
    expect(links.get("2")?.companyId).toBe("c");
    expect(links.has("3")).toBe(false);
  });
  it("links a person-named company or another county only for loans filed as plumbing/HVAC", () => {
    const people = [{ id: "p", names: ["hector garcia"], area: "CAMERON", sole: true }];
    expect(matchLoans(people, [loan({ BorrowerName: "HECTOR GARCIA", ProjectCountyName: "CAMERON", NAICSCode: "238990" })]).links.size).toBe(0);
    expect(matchLoans(people, [loan({ BorrowerName: "HECTOR GARCIA", ProjectCountyName: "CAMERON" })]).links.size).toBe(1);
    const far = loan({ LoanNumber: "4", BorrowerName: "INNERGLOW MECHANICAL LLC", ProjectCountyName: "HARRIS", NAICSCode: "811211" });
    expect(matchLoans(cos, [far]).links.size).toBe(0);
  });
  it("keeps states apart, and matches Washington by city and trade", () => {
    const wa = [{ id: "w", names: ["cool breeze"], area: "TACOMA", state: "WA", trades: ["electrical" as const] }];
    const filed = (o: object) => matchLoans([...cos, ...wa], [loan({ BorrowerState: "WA", BorrowerCity: "Tacoma", ProjectCountyName: "PIERCE", ...o })]).links.get("1")?.companyId;
    expect(filed({ NAICSCode: "238210" })).toBe("w");
    expect(filed({ BorrowerCity: "Yakima", NAICSCode: "238220" })).toBeUndefined();
  });
  it("refuses a name match filed under an unrelated industry", () => {
    const { links, otherIndustry } = matchLoans(cos, [loan({ NAICSCode: "541110" })]);
    expect(links.size).toBe(0);
    expect(otherIndustry).toBe(1);
  });
});

describe("estimate from a PPP loan", () => {
  it("turns the loan into payroll and a revenue range", () => {
    const e = pppEstimate("a", [loan({})])!;
    expect(e.payroll).toBe(480_000); // 100,000 × 12 ÷ 2.5
    expect(e.revenue_low).toBe(1_371_000); // ÷ 35%
    expect(e.revenue_high).toBe(1_920_000); // ÷ 25%
    expect(e.employees).toBe(8);
    expect(e.basis_year).toBe(2020);
    expect(e.detail.cross_check).toMatch(/agrees/);
  });
  it("prefers the first-draw loan and flags loans at a cap as a floor", () => {
    const e = pppEstimate("a", [loan({ LoanNumber: "2", ProcessingMethod: "PPS", InitialApprovalAmount: "150000" }), loan({})])!;
    expect((e.detail.loan as { number: string }).number).toBe("1");
    const self = pppEstimate("a", [loan({ InitialApprovalAmount: "20833", CurrentApprovalAmount: "20833", JobsReported: "1" })])!;
    expect(self.detail.flags).toContain("at the self-employed loan cap: payroll at least this");
  });
  it("flags headcount that disagrees with payroll", () => {
    const e = pppEstimate("a", [loan({ JobsReported: "14" })])!;
    expect(e.detail.flags).toContain("headcount and payroll disagree, so the range spans both methods");
    expect([e.revenue_low, e.revenue_high]).toEqual([1_371_000, 4_200_000]); // payroll low .. 14 × $300k
    const wild = pppEstimate("a", [loan({ JobsReported: "310" })])!;
    expect(wild.detail.flags?.toString()).toMatch(/inconsistent with payroll/);
    expect([wild.revenue_low, wild.revenue_high]).toEqual([1_371_000, 1_920_000]);
  });
  it("returns nothing for an unusable loan", () => {
    expect(pppEstimate("a", [loan({ InitialApprovalAmount: "0", CurrentApprovalAmount: "0" })])).toBeNull();
  });
});

describe("the size model", () => {
  it("ridge regression recovers a known line", () => {
    const X = Array.from({ length: 50 }, (_, i) => [1, i / 10]);
    const y = X.map(([, x]) => 2 + 3 * x);
    const [a, b] = fitRidge(X, y, 0);
    expect(a).toBeCloseTo(2, 6);
    expect(b).toBeCloseTo(3, 6);
  });
  const sig = (i: number, licenses: number): SizeSignals => ({
    id: `co${i}`,
    licenses,
    class_a: false,
    holders: licenses,
    formed_on: null,
    entity_type: "CL",
    has_website: false,
    sole_proprietor: false,
  });
  it("passes the held-back check when the signals explain payroll", () => {
    const rows = Array.from({ length: 400 }, (_, i) => {
      const lic = 1 + (i % 6);
      return { signals: sig(i, lic), payroll: 200_000 * lic * (1 + ((i % 7) - 3) / 20) };
    });
    const fit = fitAndCheck(rows)!;
    expect(fit.nTest).toBeGreaterThan(40);
    expect(fit.within50).toBeGreaterThanOrEqual(0.9);
    expect(fit.passed).toBe(true);
  });
  it("fails the check when payroll is unrelated to the signals", () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ signals: sig(i, 1 + (i % 6)), payroll: 50_000 * Math.exp(((i * 7919) % 400) / 80) }));
    const fit = fitAndCheck(rows)!;
    expect(fit.passed).toBe(false);
  });
});

describe("estimates in the fit score", () => {
  const pages = pagesMap(page({ id: "p1", text: "own site" }));
  const est = (low: number, high: number): EstimatedSize => ({
    metric: "revenue",
    low,
    high,
    currency: "USD",
    method: "PPP loan payroll (2020 loan) ÷ industry payroll share",
    basis: "market record",
  });
  const revenue = criteria({ size_metric: "revenue", size_min: 1_000_000, size_max: 5_000_000 });

  it("an overlapping estimate earns the estimated tier and moves the company to Possible", () => {
    const r = scoreCompany({ company: ACME, facts: [], financial: [], pages, criteria: revenue, estimate: est(1_400_000, 1_900_000) });
    const size = r.parts.find((p) => p.key === "size")!;
    expect(size.points).toBe(6);
    expect(size.reason).toMatch(/estimated revenue .* not a reported figure/i);
    expect(r.group).toBe("possible");
    expect(r.flags).toContain("estimated");
  });
  it("an estimate outside the target earns nothing and stays in Needs checking", () => {
    const r = scoreCompany({ company: ACME, facts: [], financial: [], pages, criteria: revenue, estimate: est(20_000_000, 30_000_000) });
    expect(r.parts.find((p) => p.key === "size")!.points).toBe(0);
    expect(r.group).toBe("needs_checking");
    expect(r.group_reason).toMatch(/estimate falls outside/);
  });
  it("a verified reported figure always wins over an estimate", () => {
    const r = scoreCompany({
      company: ACME,
      facts: [],
      financial: [fin({ metric: "revenue", value_low: 3_000_000, value_high: 3_000_000 })],
      pages,
      criteria: revenue,
      estimate: est(20_000_000, 30_000_000),
    });
    expect(r.group).toBe("confirmed");
  });
  it("an estimate in a different metric is ignored", () => {
    const r = scoreCompany({ company: ACME, facts: [], financial: [], pages, criteria: criteria(), estimate: est(1_400_000, 1_900_000) });
    expect(r.parts.find((p) => p.key === "size")!.points).toBe(0);
  });
  it("converts to EBITDA only with a sourced margin benchmark", () => {
    const found = { row: { company_id: "a", method: "ppp" as const, confidence: "payroll record" as const, revenue_low: 10e6, revenue_high: 20e6, basis_year: 2020 }, basis: "market record" };
    expect(estimateInMetric(found, "ebitda", null)).toBeNull();
    const e = estimateInMetric(found, "ebitda", { industry_key: "hvac", margin_low: 0.08, margin_high: 0.12, source_url: "https://x.example", source_date: "2025-01-01", entered_by: "t" })!;
    expect([e.low, e.high]).toEqual([800_000, 2_400_000]);
  });
});
