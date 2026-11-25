import { describe, expect, it } from "vitest";
import { parseMoney, quoteSupportsValue } from "@/lib/money";
import { scoreCompany } from "@/lib/score";
import { ACME, criteria, fin, page, pagesMap } from "./fixtures/builders";

describe("parseMoney", () => {
  it('parses "$12.5M"', () => {
    expect(parseMoney("EBITDA of $12.5M last year")).toEqual([
      { low: 12_500_000, high: 12_500_000, currency: "USD", original_text: "$12.5M" },
    ]);
  });

  it('parses "12.5 million" with no currency marker', () => {
    const [f] = parseMoney("revenue reached 12.5 million in 2024");
    expect(f.low).toBe(12_500_000);
    expect(f.currency).toBeNull();
  });

  it('parses "$10-15 million" as a range', () => {
    const [f] = parseMoney("annual sales of $10-15 million");
    expect(f).toMatchObject({ low: 10_000_000, high: 15_000_000, currency: "USD" });
  });

  it("parses en-dash and 'to' ranges with units on both sides", () => {
    expect(parseMoney("$10M – $15M")[0]).toMatchObject({ low: 10_000_000, high: 15_000_000 });
    expect(parseMoney("$500K to $1M")[0]).toMatchObject({ low: 500_000, high: 1_000_000 });
  });

  it("parses comma-grouped figures", () => {
    expect(parseMoney("$1,200,000 in revenue")[0]).toMatchObject({ low: 1_200_000, high: 1_200_000 });
  });

  it("ignores bare numbers, years and words starting with m", () => {
    expect(parseMoney("Founded in 2019 with 45 employees and 12 months of backlog")).toEqual([]);
  });

  it("recognises non-USD currencies", () => {
    expect(parseMoney("revenue of €12M")[0].currency).toBe("EUR");
    expect(parseMoney("turnover of £3.2 million")[0].currency).toBe("GBP");
  });

  it("matches claimed values within rounding", () => {
    expect(quoteSupportsValue("about $12.5 million", 12_500_000, 12_500_000)).toBe(true);
    expect(quoteSupportsValue("about $12.5 million", 12_550_000, 12_550_000)).toBe(true);
    expect(quoteSupportsValue("about $12 million", 15_000_000, 15_000_000)).toBe(false);
  });

  it("keeps a non-USD figure from matching a USD range", () => {
    const p = page({ id: "p1", text: "Acme Heating & Air reported EBITDA of €5M in 2025." });
    const f = fin({ currency: "EUR", quote: "EBITDA of €5M" });
    const r = scoreCompany({ company: ACME, facts: [], financial: [f], pages: pagesMap(p), criteria: criteria() });
    expect(r.parts.find((x) => x.key === "size")!.points).toBe(0);
    expect(r.group).not.toBe("confirmed");
  });
});

describe("parseMoney on scraped text", () => {
  it('reads "$745Mper year" (space lost in extraction) as $745M USD', () => {
    expect(parseMoney("estimated annual revenue is currently $745Mper year.")[0]).toMatchObject({ low: 745e6, high: 745e6, currency: "USD" });
  });
  it("still ignores lowercase words after a bare number", () => {
    expect(parseMoney("open 7days a week, 24hours")).toEqual([]);
  });
});
