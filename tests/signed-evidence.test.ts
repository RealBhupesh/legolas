import { describe, expect, it } from "vitest";
import type { FactsExtraction } from "@/lib/ai/schemas";
import { evaluateExtraction } from "@/lib/evaluate";
import { parseMoney } from "@/lib/money";
import { scoreCompany } from "@/lib/score";
import { ACME, criteria, page, pagesMap } from "./fixtures/builders";

type Quote = { text: string; quote?: string; low: number; high?: number };

function evaluate(...claims: Quote[]) {
  const sources = claims.map((c, i) => {
    const id = `p${i + 1}`;
    return page({ id, text: `In fiscal 2025, the company reported ${c.text}.` });
  });
  const pages = pagesMap(...sources);
  const ex: FactsExtraction = {
    entity_name: ACME.display_name, aliases: [], hq_city: "Dayton", hq_state: "OH", facts: [],
    financial_facts: claims.map((c, i) => ({
      page_id: sources[i].id, entity_name_in_source: ACME.display_name,
      quote: c.quote ?? c.text, metric: "ebitda", value_low: c.low, value_high: c.high ?? c.low,
      adjusted: false, period_type: "annual", fiscal_year: "2025", as_of_date: "",
      original_text: "", source_type_suggestion: "company_reported",
    })),
  };
  let id = 0;
  const { facts, financial } = evaluateExtraction(
    ex, pages, new Map(sources.map((p) => [p.id, p.id])), ACME, "OH", () => `f${++id}`,
    new Date("2026-11-25T00:00:00Z"),
  );
  const score = scoreCompany({ company: ACME, pages, facts, financial, criteria: criteria() });
  return { financial, group: score.group, size: score.parts.find((p) => p.key === "size")?.points };
}

// Synthetic pages and fixed expectations; these are not discovery examples.
describe("financial sign evidence", () => {
  it.each(["-$6 million", "$-6 million", "−$6 million", "− $6 million"])("does not verify a positive claim from %s", (amount) => {
    const result = evaluate({ text: `EBITDA of ${amount}`, low: 6e6 });
    expect(result.financial[0]).toMatchObject({ verification_status: "unverified", verification_reason: "value_mismatch" });
    expect(result).toMatchObject({ group: "needs_checking", size: 0 });
  });

  it.each(["-$6 million", "$-6 million", "−$6 million", "− $6 million"])("retains a correctly signed figure from %s", (amount) => {
    const result = evaluate({ text: `EBITDA of ${amount}`, low: -6e6 });
    expect(result.financial[0]).toMatchObject({ verification_status: "source_states", currency: "USD", value_low: -6e6 });
    expect(result.group).toBe("outside");
  });

  it("keeps a dash introducing a positive amount distinct from a minus sign", () => {
    expect(evaluate({ text: "EBITDA—$6 million", low: 6e6 })).toMatchObject({ group: "confirmed", size: 35 });
    const misquoted = evaluate({ text: "EBITDA—$6 million", quote: "EBITDA-$6 million", low: -6e6 });
    expect(misquoted.financial[0].verification_status).toBe("unverified");
  });

  it.each([["$6–8 million", "$6-8 million"], ["$6M — $8M", "$6M - $8M"]])(
    "keeps valid range citations across equivalent dash punctuation: %s", (source, quote) => {
      expect(evaluate({ text: "EBITDA of " + source, quote: "EBITDA of " + quote, low: 6e6, high: 8e6 })).toMatchObject({
        group: "confirmed", size: 35,
      });
    },
  );

  it("abstains on an ambiguous spaced ASCII hyphen even when the excerpt drops it", () => {
    for (const quote of ["EBITDA was - $6 million", "$6 million"]) {
      const r = evaluate({ text: "EBITDA was - $6 million", quote, low: 6e6 });
      expect(r.financial[0].verification_status).toBe("unverified");
      expect(r.group).toBe("needs_checking");
    }
  });

  it("keeps signs on both endpoints and still recognises an unsigned dash range", () => {
    const negative = evaluate({ text: "EBITDA of -$8M to -$6M", low: -8e6, high: -6e6 });
    expect(negative.financial[0]).toMatchObject({ verification_status: "source_states", value_low: -8e6, value_high: -6e6, currency: "USD" });
    expect(parseMoney("$6–8 million")[0]).toMatchObject({ low: 6e6, high: 8e6, currency: "USD" });
  });

  it("flags otherwise credible reports disagreeing about the sign in the same period", () => {
    const result = evaluate(
      { text: "EBITDA of $6 million", low: 6e6 },
      { text: "EBITDA of -$6 million", low: -6e6 },
    );
    expect(result.financial.map((f) => [f.verification_status, f.conflict])).toEqual([
      ["source_states", true], ["source_states", true],
    ]);
    expect(result).toMatchObject({ group: "needs_checking", size: 15 });
  });
  it("abstains on an unsigned accounting-style parenthesis instead of reading a positive amount", () => {
    for (const quote of ["EBITDA of ($6 million)", "$6 million"]) {
      const r = evaluate({ text: "EBITDA of ($6 million)", quote, low: 6e6 });
      expect(r.financial[0].verification_status).toBe("unverified");
      expect(r.group).toBe("needs_checking");
    }
  });

});
