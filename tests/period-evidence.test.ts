import { describe, expect, it } from "vitest";
import type { FactsExtraction } from "@/lib/ai/schemas";
import * as repo from "@/lib/db/repo";
import { rescoreRun } from "@/lib/pipeline";
import { rescoreFixture } from "./fixtures/rescore";
import { evaluateExtraction } from "@/lib/evaluate";
import { scoreCompany } from "@/lib/score";
import { ACME, criteria, page, pagesMap } from "./fixtures/builders";

type Case = {
  title: string; text: string; quote: string; fiscal?: string; date?: string; published?: string;
  figure?: number; period?: "annual" | "ttm";
};

function run(c: Case) {
  const p = page({ id: "retained", text: c.text, source_date: c.published ?? null });
  const pages = pagesMap(p);
  const extraction: FactsExtraction = {
    entity_name: ACME.display_name, aliases: [], hq_city: "Dayton", hq_state: "OH", facts: [],
    financial_facts: [{
      page_id: "p1", entity_name_in_source: ACME.display_name,
      quote: c.quote, metric: "ebitda", value_low: c.figure ?? 6e6, value_high: c.figure ?? 6e6,
      adjusted: false, period_type: c.period ?? "annual", fiscal_year: c.fiscal ?? "", as_of_date: c.date ?? "",
      original_text: "", source_type_suggestion: "company_reported",
    }],
  };
  const { facts, financial } = evaluateExtraction(
    extraction, pages, new Map([["p1", p.id]]), ACME, "OH", () => "figure",
    new Date("2026-11-25T00:00:00Z"),
  );
  const score = scoreCompany({ company: ACME, facts, financial, pages, criteria: criteria() });
  return { fact: financial[0], group: score.group, size: score.parts.find((p) => p.key === "size")?.points };
}

// Frozen independently of the verifier. Only synthetic stored pages, no discovery inputs.
const holdout: Case[] = [
  {
    title: "fresh publication, no reporting period",
    text: "The company reported EBITDA of $6 million.", quote: "EBITDA of $6 million", published: "2025-09-01",
  },
  {
    title: "invented fiscal year for a historic result",
    text: "In fiscal 2020 the company reported EBITDA of $6 million.", quote: "EBITDA of $6 million", fiscal: "2025",
  },
  {
    title: "comparison with a different year",
    text: "The company reported EBITDA of $6 million in 2020 and $14 million in 2025.", quote: "EBITDA of $6 million", fiscal: "2025",
  },
  {
    title: "publication year in a preceding sentence",
    text: "The website was updated in 2025. The company reported EBITDA of $6 million.", quote: "EBITDA of $6 million", fiscal: "2025",
  },
  {
    title: "invented calendar date",
    text: "The company reported EBITDA of $6 million.", quote: "EBITDA of $6 million", date: "2025-03-31",
  },
  {
    title: "impossible quoted calendar date",
    text: "For the period ended 2025-02-31, EBITDA was $6 million.", quote: "EBITDA was $6 million", date: "2025-02-31",
  },
  {
    title: "out-of-range amount whose date is undated",
    text: "The company reported EBITDA of $30 million.", quote: "EBITDA of $30 million", figure: 30e6, published: "2025-09-01",
  },
];

describe("source-grounded financial recency", () => {
  it.each(holdout)("abstains on dating without discarding a real amount: $title", (c) => {
    const r = run(c);
    expect(r.fact).toMatchObject({
      verification_status: "source_states", fiscal_year: null, as_of_date: null,
      source_date: c.published ?? null, undated: true,
    });
    expect(r).toMatchObject({ group: "needs_checking", size: c.figure === 30e6 ? 0 : 15 });
  });

  it.each([
    { title: "explicit fiscal year in the quote", text: "EBITDA of $6 million for fiscal 2025.", quote: "EBITDA of $6 million for fiscal 2025", fiscal: "2025" },
    { title: "one fiscal year in the same statement", text: "In FY2025, the company reported EBITDA of $6 million.", quote: "EBITDA of $6 million", fiscal: "2025" },
    { title: "calendar date for a trailing period", text: "For the trailing twelve months ended 2025-03-31, EBITDA was $6 million.", quote: "EBITDA was $6 million", date: "2025-03-31", period: "ttm" as const },
  ])("keeps a verifiably recent figure: $title", (c) => {
    const r = run(c);
    expect(r.fact).toMatchObject({ verification_status: "source_states", stale: false, undated: false });
    expect(r).toMatchObject({ group: "confirmed", size: 35 });
  });

  it("preserves an explicitly stale fiscal year even when republished recently", () => {
    const r = run({
      title: "", text: "EBITDA was $6 million in fiscal 2020.", quote: "EBITDA was $6 million", fiscal: "2020", published: "2025-09-01",
    });
    expect(r.fact).toMatchObject({ verification_status: "source_states", fiscal_year: 2020, stale: true, undated: false });
    expect(r).toMatchObject({ group: "needs_checking", size: 15 });
  });
  it("reverifies a previously stored period when rescoring available evidence", async () => {
    const f = await rescoreFixture(3);
    try {
      const storedYear = new Date().getUTCFullYear() - 1;
      const company = f.ids[1];
      // Keep the literal amount and its excerpt; only the claimed period disagrees.
      await f.db.query(
        "UPDATE pages SET text = replace(text,$1,$2) WHERE run_id=$3 AND company_id=$4",
        [`in ${storedYear}`, "in 2020", f.runId, company],
      );
      await f.db.query(
        "UPDATE financial_facts SET data = jsonb_set(data, '{quote}', to_jsonb(replace(data->>'quote', $1, ''))) WHERE run_id=$2 AND company_id=$3",
        [` in ${storedYear}`, f.runId, company],
      );
      await rescoreRun(f.db, f.runId, f.thesis);
      const view = await repo.runView(f.db, f.runId);
      const evidence = view?.financial.find((record) => record.company_id === company);
      expect(evidence).toMatchObject({ verification_status: "source_states", fiscal_year: null, undated: true });
      expect(view?.companies.find((row) => row.company_id === company)?.result_group).toBe("needs_checking");
    } finally {
      await f.close();
    }
  }, 15_000);

});
