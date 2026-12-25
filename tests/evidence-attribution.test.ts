import { describe, expect, it } from "vitest";
import type { FactsExtraction } from "@/lib/ai/schemas";
import { evaluateExtraction } from "@/lib/evaluate";
import { headlineFigure } from "@/lib/financial";
import { scoreCompany } from "@/lib/score";
import { ACME, criteria, page, pagesMap } from "./fixtures/builders";

const mixedText = "Acme Heating & Air reported revenue of $6 million and EBITDA of $800,000 in 2025.";
const today = new Date("2026-11-25T00:00:00Z");

function evaluate(quote: string, value: number, text = mixedText, metric: "revenue" | "ebitda" = "ebitda") {
  const p = page({ id: "stored-page", text });
  const pages = pagesMap(p);
  const extraction: FactsExtraction = {
    entity_name: ACME.display_name, aliases: [], hq_city: "Dayton", hq_state: "OH",
    facts: [],
    financial_facts: [{
      page_id: "p1", entity_name_in_source: ACME.display_name, quote,
      metric, adjusted: false, value_low: value, value_high: value,
      original_text: "", period_type: "annual", fiscal_year: "2025", as_of_date: "",
      source_type_suggestion: "company_reported",
    }],
  };
  const { facts, financial } = evaluateExtraction(
    extraction, pages, new Map([["p1", p.id]]), ACME, "OH", () => "financial-claim", today,
  );
  const score = scoreCompany({ company: ACME, facts, financial, pages, criteria: criteria() });
  return { claim: financial[0], group: score.group, size: score.parts.find((p) => p.key === "size")?.points };
}

describe("independent attribution of financial evidence", () => {
  it.each([
    mixedText,
    "$6 million",
    "$6 million and EBITDA",
    "$6 million and EBITDA of $800,000",
  ])("abstains instead of assigning the revenue figure to EBITDA: %s", (quote) => {
    const result = evaluate(quote, 6e6);
    expect(result.claim).toMatchObject({ verification_status: "unverified", verification_reason: "ambiguous_metric" });
    expect(result).toMatchObject({ group: "needs_checking", size: 0 });
  });

  it("does not mistake the prefix of a different amount for its own figure", () => {
    const result = evaluate(
      "$600,000 and EBITDA $600,000,000", 600_000,
      "Acme Heating & Air reported revenue of $600,000 and EBITDA $600,000,000 in 2025.",
    );
    expect(result.claim).toMatchObject({ verification_status: "unverified", verification_reason: "ambiguous_metric" });
  });

  it("still verifies a narrow metric-and-amount quote in a mixed sentence", () => {
    const result = evaluate("EBITDA of $800,000", 800_000);
    expect(result.claim.verification_status).toBe("source_states");
    expect(result.group).toBe("outside");
  });

  it("accepts a clear amount-before-label quote in a mixed sentence", () => {
    const result = evaluate(
      "$6 million in revenue", 6e6,
      "Acme Heating & Air reported $6 million in revenue and $800,000 in EBITDA in 2025.", "revenue",
    );
    expect(result.claim.verification_status).toBe("source_states");
  });

  it("preserves amount-only quotes when the enclosing sentence names only one metric", () => {
    const result = evaluate(
      "$6 million", 6e6,
      "Acme Heating & Air reported EBITDA of $6 million in 2025.",
    );
    expect(result.claim.verification_status).toBe("source_states");
    expect(result).toMatchObject({ group: "confirmed", size: 35 });
  });

  it("does not relabel an explicit revenue-only quote as ambiguous EBITDA evidence", () => {
    expect(evaluate("revenue of $6 million", 6e6).claim.verification_reason).toBe("metric_mismatch");
  });
});

describe("a fact that comes without a quote", () => {
  const text = "Acme Heating & Air. Call (937) 555-0100. Boiler Repair. Family-owned since 1980.";
  const verdict = (field: "phone" | "service" | "ownership", value: string) => {
    const p = page({ id: "stored-page", text });
    const extraction: FactsExtraction = {
      entity_name: ACME.display_name, aliases: [], hq_city: "", hq_state: "", financial_facts: [],
      facts: [{ page_id: "p1", field, value, quote: "", ownership_type: field === "ownership" ? "independent" : "not_applicable" }],
    };
    return evaluateExtraction(extraction, pagesMap(p), new Map([["p1", p.id]]), ACME, "OH", () => "f", today).facts[0].verification_status;
  };
  it("counts when the page has the value word for word", () => {
    expect(verdict("phone", "(937) 555-0100")).toBe("source_states");
    expect(verdict("service", "Boiler Repair")).toBe("source_states");
  });
  it("does not count when the page doesn't, or when it is a judgment about ownership", () => {
    expect(verdict("phone", "(937) 555-0199")).toBe("unverified");
    expect(verdict("service", "Boiler repairs and more")).toBe("unverified");
    expect(verdict("ownership", "Family-owned")).toBe("unverified");
  });
});

/** What a small model really returned for contractors whose sites state no revenue. */
describe("figures a model made up", () => {
  const read = (quote: string, low: number, high: number) => {
    const p = page({ id: "stored-page", text: "Acme Heating & Air. $59 tune up offer. Installation: $100 to $200. Since 2019, serving Dayton." });
    const extraction: FactsExtraction = {
      entity_name: ACME.display_name, aliases: [], hq_city: "", hq_state: "",
      facts: [{ page_id: "p1", field: "service", value: "Generator installation", quote: "$100", ownership_type: "not_applicable" }],
      financial_facts: [{
        page_id: "p1", entity_name_in_source: ACME.display_name, quote, metric: "revenue", adjusted: false, value_low: low, value_high: high,
        original_text: "", period_type: "annual", fiscal_year: "", as_of_date: "", source_type_suggestion: "company_reported",
      }],
    };
    return evaluateExtraction(extraction, pagesMap(p), new Map([["p1", p.id]]), ACME, "OH", () => "f", today);
  };
  it("drops a zero, and an amount with no text behind it", () => {
    expect(read("Since 2019, serving Dayton", 0, 0).financial).toEqual([]);
    expect(read("", 59_000, 147_000).financial).toEqual([]);
  });
  it("keeps a rejected price out of the results list", () => {
    const { financial } = read("$100 to $200", 100_000, 300_000);
    expect(financial).toMatchObject([{ verification_status: "unverified" }]);
    expect(headlineFigure(financial, { size_metric: "revenue" })).toBeNull();
  });
  it("does not let a bare price back up a service", () => {
    expect(read("", 0, 0).facts[0]).toMatchObject({ verification_status: "unverified", verification_reason: "value_mismatch" });
  });
});
