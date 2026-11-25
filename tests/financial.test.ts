import { describe, expect, it } from "vitest";
import { applyFinancialFlags, estimateEbitda, staleFlags } from "@/lib/financial";
import { scoreCompany } from "@/lib/score";
import type { MarginBenchmark } from "@/lib/types";
import { ACME, criteria, fin, pagesMap, page } from "./fixtures/builders";

const today = new Date("2026-11-25T00:00:00Z");
const pages = pagesMap(page({ id: "p1", text: "x" }));
const benchmark: MarginBenchmark = {
  industry_key: "hvac",
  margin_low: 0.08,
  margin_high: 0.12,
  source_url: "https://example.org/benchmark",
  source_date: "2025-06-01",
  entered_by: "analyst",
};
let seq = 0;
const newId = () => `est${++seq}`;

function sizePoints(financial: ReturnType<typeof fin>[], c = criteria()) {
  const r = scoreCompany({ company: ACME, facts: [], financial, pages, criteria: c });
  return { points: r.parts.find((p) => p.key === "size")!.points, group: r.group, flags: r.flags };
}

describe("financial facts", () => {
  it("an SDE figure in range does not satisfy an EBITDA thesis", () => {
    const { points, group } = sizePoints([fin({ metric: "sde", value_low: 5e6, value_high: 5e6 })]);
    expect(points).toBe(0);
    expect(group).toBe("needs_checking");
  });

  it("a revenue figure does not satisfy an EBITDA thesis without a benchmark", () => {
    const rev = fin({ metric: "revenue", value_low: 30e6, value_high: 30e6 });
    expect(estimateEbitda([rev], criteria(), null, newId)).toBeNull();
    const { points } = sizePoints([rev]);
    expect(points).toBe(0);
  });

  it("revenue -> EBITDA estimate needs a sourced benchmark row and never reaches Confirmed", () => {
    const rev = fin({ metric: "revenue", value_low: 50e6, value_high: 50e6, period_type: "annual", fiscal_year: 2025 });
    const noSource = { ...benchmark, source_url: "" };
    expect(estimateEbitda([rev], criteria(), noSource, newId)).toBeNull();

    const est = estimateEbitda([rev], criteria(), benchmark, newId)!;
    expect(est).not.toBeNull();
    expect(est.source_type).toBe("our_calculation");
    expect(est.value_low).toBe(4_000_000);
    expect(est.value_high).toBe(6_000_000);
    const { points, group } = sizePoints([rev, est]);
    expect(points).toBe(12);
    expect(group).toBe("possible");
  });

  it("no estimate for a revenue thesis, a stale revenue figure, or a run-rate figure", () => {
    const rev = fin({ metric: "revenue", value_low: 50e6, value_high: 50e6 });
    expect(estimateEbitda([rev], criteria({ size_metric: "revenue" }), benchmark, newId)).toBeNull();
    expect(estimateEbitda([{ ...rev, stale: true }], criteria(), benchmark, newId)).toBeNull();
    expect(estimateEbitda([{ ...rev, period_type: "run_rate" }], criteria(), benchmark, newId)).toBeNull();
  });

  it("stale figures get the stale flag and the 15-point case", () => {
    const [f] = applyFinancialFlags([fin({ fiscal_year: 2020 })], today);
    expect(f.stale).toBe(true);
    const { points, group, flags } = sizePoints([f]);
    expect(points).toBe(15);
    expect(group).toBe("needs_checking");
    expect(flags).toContain("stale");
  });

  it("undated figures get the undated flag and the 15-point case", () => {
    const [f] = applyFinancialFlags([fin({ fiscal_year: null, as_of_date: null, source_date: null })], today);
    expect(f.undated).toBe(true);
    expect(staleFlags(f, today)).toEqual({ stale: false, undated: true });
    expect(sizePoints([f]).points).toBe(15);
  });

  it("figures conflicting by more than 25% get the conflict flag and the 15-point case", () => {
    const flagged = applyFinancialFlags(
      [fin({ value_low: 4e6, value_high: 4e6 }), fin({ value_low: 6e6, value_high: 6e6, source_type: "news_report" })],
      today,
    );
    expect(flagged.every((f) => f.conflict)).toBe(true);
    const { points, flags } = sizePoints(flagged);
    expect(points).toBe(15);
    expect(flags).toContain("conflict");
  });

  it("figures within 25% do not conflict", () => {
    const flagged = applyFinancialFlags([fin({ value_low: 5e6, value_high: 5e6 }), fin({ value_low: 5.5e6, value_high: 5.5e6 })], today);
    expect(flagged.some((f) => f.conflict)).toBe(false);
    expect(sizePoints(flagged).points).toBe(35);
  });

  it("a current, reported, in-range figure is a confirmed match", () => {
    const { points, group } = sizePoints(applyFinancialFlags([fin({})], today));
    expect(points).toBe(35);
    expect(group).toBe("confirmed");
  });

  it("a current, reported figure out of range is outside criteria", () => {
    const { group } = sizePoints(applyFinancialFlags([fin({ value_low: 40e6, value_high: 40e6 })], today));
    expect(group).toBe("outside");
  });

  it("third-party estimates and broker listings earn 10 and are possible matches", () => {
    expect(sizePoints([fin({ source_type: "third_party_estimate" })])).toMatchObject({ points: 10, group: "possible" });
    expect(sizePoints([fin({ source_type: "broker_listing" })])).toMatchObject({ points: 10, group: "possible" });
  });

  it("a news_report type that only the model suggested cannot reach Confirmed", () => {
    const { points, group } = sizePoints([fin({ source_type: "news_report", source_type_from_model: true })]);
    expect(points).toBe(15);
    expect(group).toBe("needs_checking");
  });
});
