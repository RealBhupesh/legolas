import { describe, expect, it } from "vitest";
import type { FactsExtraction } from "@/lib/ai/schemas";
import { evaluateExtraction } from "@/lib/evaluate";
import { scoreCompany } from "@/lib/score";
import { ACME, criteria, page, pagesMap } from "./fixtures/builders";

function evaluate(statement: string, quote: string, low: number, high = low) {
  const p = page({ id: "evidence", text: statement });
  const pages = pagesMap(p);
  const extraction: FactsExtraction = {
    entity_name: ACME.display_name, aliases: [], hq_city: "Dayton", hq_state: "OH", facts: [],
    financial_facts: [{
      page_id: "p1", entity_name_in_source: ACME.display_name,
      quote, metric: "ebitda", value_low: low, value_high: high,
      adjusted: false, period_type: "annual", fiscal_year: "2025", as_of_date: "",
      original_text: "", source_type_suggestion: "company_reported",
    }],
  };
  const { facts, financial } = evaluateExtraction(
    extraction, pages, new Map([["p1", p.id]]), ACME, "OH", () => "amount",
    new Date("2026-11-25T00:00:00Z"),
  );
  const score = scoreCompany({ company: ACME, pages, facts, financial, criteria: criteria() });
  return {
    status: financial[0].verification_status, reason: financial[0].verification_reason,
    group: score.group, points: score.parts.find((p) => p.key === "size")?.points,
  };
}

describe("financial amount boundaries", () => {
  it.each([
    ["dropped digit group", "EBITDA was $6,000,000,000 in 2025.", "EBITDA was $6,000,000", 6e6],
    ["dropped decimal and scale", "EBITDA was $6.5 million in 2025.", "EBITDA was $6", 6],
    ["dropped scale word", "EBITDA was $6 million in 2025.", "EBITDA was $6", 6],
    ["dropped currency prefix", "EBITDA was C$6 million in 2025.", "$6 million", 6e6],
    ["dropped negative sign", "EBITDA was -$6 million in 2025.", "$6 million", 6e6],
    ["range start alone", "EBITDA was $6 million to $8 million in 2025.", "EBITDA was $6 million", 6e6],
    ["range end alone", "EBITDA was $6 million to $8 million in 2025.", "$8 million", 8e6],
  ] as const)("abstains when the excerpt has a %s", (_, statement, quote, amount) => {
    expect(evaluate(statement, quote, amount)).toEqual({
      status: "unverified", reason: "partial_money_quote", group: "needs_checking", points: 0,
    });
  });

  it("finds a complete later occurrence instead of anchoring to a clipped first match", () => {
    const statement = "Historical claim: EBITDA was $6,000,000,000 in 2010. EBITDA was $6,000,000 in 2025.";
    expect(evaluate(statement, "EBITDA was $6,000,000", 6e6)).toMatchObject({
      status: "source_states", group: "confirmed", points: 35,
    });
  });

  it("keeps the amount at a sentence boundary without borrowing an adjacent year", () => {
    expect(evaluate("EBITDA was $6,000,000. This was the 2025 result.", "EBITDA was $6,000,000", 6e6)).toMatchObject({
      status: "source_states", group: "needs_checking", points: 15,
    });
  });

  it("does not treat a following non-financial count as a range endpoint", () => {
    expect(evaluate("EBITDA was $6 million and 12 staff joined in 2025.", "EBITDA was $6 million", 6e6)).toMatchObject({
      status: "source_states", group: "confirmed",
    });
  });

  it("keeps complete amounts and ranges in a short excerpt", () => {
    expect(evaluate("EBITDA was $6 million, up 20 percent in 2025.", "EBITDA was $6 million", 6e6)).toMatchObject({
      status: "source_states", group: "confirmed",
    });
    expect(evaluate("EBITDA was $6 million to $8 million in 2025.", "EBITDA was $6 million to $8 million", 6e6, 8e6)).toMatchObject({
      status: "source_states", group: "confirmed",
    });
  });
});
