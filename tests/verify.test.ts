import { describe, expect, it } from "vitest";
import { verifyAboutFact, verifyFinancialFact } from "@/lib/verify";
import { ACME, page, pagesMap } from "./fixtures/builders";

const ownPage = page({
  id: "p1",
  text: `About us\nAcme Heating & Air is a family-owned HVAC contractor based in Dayton, Ohio.
  In 2025 the company generated $12M in revenue and EBITDA of $2.4 million.
  We install furnaces and air conditioning systems across the Miami Valley.`,
});

const newsPage = page({
  id: "p2",
  url: "https://www.daytonbusiness.com/story",
  registrable_domain: "daytonbusiness.com",
  text: "Local roundup. Beta Mechanical Inc. reported EBITDA of $3 million in 2024, its owner said.",
});

const pdfPage = page({
  id: "p3",
  url: "https://www.acmehvac.com/report.pdf",
  content_type: "application/pdf",
  text: "",
  text_status: "unsupported_format",
});

const pages = pagesMap(ownPage, newsPage, pdfPage);

describe("verifyFinancialFact", () => {
  it("passes when the page states the value, metric and company", () => {
    const r = verifyFinancialFact(
      { page_id: "p1", quote: "EBITDA of $2.4 million", metric: "ebitda", value_low: 2_400_000, value_high: 2_400_000 },
      pages,
      ACME,
      "company_reported",
    );
    expect(r).toEqual({ status: "source_states", reason: null });
  });

  it("tolerates curly quotes, dashes and whitespace differences", () => {
    const p = page({ id: "px", text: "Acme’s revenue — about $12M — in 2025." });
    const r = verifyFinancialFact(
      { page_id: "px", quote: "Acme's revenue - about $12M", metric: "revenue", value_low: 12e6, value_high: 12e6 },
      pagesMap(p),
      ACME,
      "company_reported",
    );
    expect(r.status).toBe("source_states");
  });

  it("quote missing from the page text -> unverified (quote_not_found)", () => {
    const r = verifyFinancialFact(
      { page_id: "p1", quote: "EBITDA of $9 million", metric: "ebitda", value_low: 9e6, value_high: 9e6 },
      pages,
      ACME,
      "company_reported",
    );
    expect(r).toEqual({ status: "unverified", reason: "quote_not_found" });
  });

  it('quote says "$12M in revenue" but the claim is $12M EBITDA -> metric_mismatch', () => {
    const r = verifyFinancialFact(
      { page_id: "p1", quote: "$12M in revenue", metric: "ebitda", value_low: 12e6, value_high: 12e6 },
      pages,
      ACME,
      "company_reported",
    );
    expect(r).toEqual({ status: "unverified", reason: "metric_mismatch" });
  });

  it("quote says $12M but the claim is $15M -> value_mismatch", () => {
    const r = verifyFinancialFact(
      { page_id: "p1", quote: "$12M in revenue", metric: "revenue", value_low: 15e6, value_high: 15e6 },
      pages,
      ACME,
      "company_reported",
    );
    expect(r).toEqual({ status: "unverified", reason: "value_mismatch" });
  });

  it("quote names a different company -> entity_mismatch", () => {
    const r = verifyFinancialFact(
      { page_id: "p2", quote: "reported EBITDA of $3 million", metric: "ebitda", value_low: 3e6, value_high: 3e6 },
      pages,
      ACME,
      "news_report",
    );
    expect(r).toEqual({ status: "unverified", reason: "entity_mismatch" });
  });

  it("entity named in source that is not this company -> entity_mismatch even on own domain", () => {
    const r = verifyFinancialFact(
      {
        page_id: "p1",
        quote: "EBITDA of $2.4 million",
        metric: "ebitda",
        value_low: 2.4e6,
        value_high: 2.4e6,
        entity_name_in_source: "Zeta Plumbing",
      },
      pages,
      ACME,
      "company_reported",
    );
    expect(r.reason).toBe("entity_mismatch");
  });

  it("fact citing only a search result with no fetched page -> no_page", () => {
    const r = verifyFinancialFact(
      { page_id: "search-result-1", quote: "EBITDA of $2.4 million", metric: "ebitda", value_low: 2.4e6, value_high: 2.4e6 },
      pages,
      ACME,
      null,
    );
    expect(r).toEqual({ status: "unverified", reason: "no_page" });
  });

  it("PDF page -> unsupported_format", () => {
    const r = verifyFinancialFact(
      { page_id: "p3", quote: "EBITDA of $2.4 million", metric: "ebitda", value_low: 2.4e6, value_high: 2.4e6 },
      pages,
      ACME,
      "company_reported",
    );
    expect(r).toEqual({ status: "unsupported_format", reason: "unsupported_format" });
  });

  it("cash flow counts as SDE only on broker listings", () => {
    const listing = page({
      id: "pb",
      url: "https://www.bizbuysell.com/listing/1",
      registrable_domain: "bizbuysell.com",
      text: "Established HVAC company. Acme Heating & Air cash flow: $1.1M.",
    });
    const claim = { page_id: "pb", quote: "cash flow: $1.1M", metric: "sde" as const, value_low: 1.1e6, value_high: 1.1e6 };
    expect(verifyFinancialFact(claim, pagesMap(listing), ACME, "broker_listing").status).toBe("source_states");
    expect(verifyFinancialFact(claim, pagesMap(listing), ACME, "news_report").reason).toBe("metric_mismatch");
  });
});

describe("verifyAboutFact", () => {
  it("verifies a service quote on the company's own site", () => {
    expect(verifyAboutFact({ page_id: "p1", quote: "We install furnaces and air conditioning systems" }, pages, ACME).status).toBe(
      "source_states",
    );
  });

  it("an about fact quoted from another company's page fails the company check", () => {
    expect(verifyAboutFact({ page_id: "p2", quote: "its owner said" }, pages, ACME).reason).toBe("entity_mismatch");
  });
});

describe("quote matching on extracted text", () => {
  it("ignores markdown emphasis markers left by text extractors", () => {
    const p = page({ id: "pm", text: "75+_Locations_ With locations nationwide, expert service is never far away." });
    expect(verifyAboutFact({ page_id: "pm", quote: "75+ Locations With locations nationwide" }, pagesMap(p), ACME).status).toBe("source_states");
  });
  it("still rejects a reordered quote", () => {
    const p = page({ id: "pr", text: "Call 866-963-7996 today. Image 2: Acme Heating & Air" });
    expect(verifyAboutFact({ page_id: "pr", quote: "Image 2: Acme Heating & Air 866-963-7996" }, pagesMap(p), ACME).reason).toBe("quote_not_found");
  });
});

describe("about-fact values must come from their quote", () => {
  const p = page({
    id: "pv",
    text: "In 1921 George moved the business from Oakland to San Francisco. Call (415) 522-0966. Visit us at 3281 Mission Street, San Francisco, CA 94110. We are a family-owned company.",
  });
  const pages = pagesMap(p);
  it("rejects an address whose quote is about something else", () => {
    const r = verifyAboutFact({ page_id: "pv", quote: "In 1921 George moved the business from Oakland to San Francisco", field: "hq_address", value: "3281 Mission Street" }, pages, ACME);
    expect(r.reason).toBe("value_mismatch");
  });
  it("accepts an address that is in its quote", () => {
    const r = verifyAboutFact({ page_id: "pv", quote: "3281 Mission Street, San Francisco, CA 94110", field: "hq_address", value: "3281 Mission St, San Francisco, CA 94110" }, pages, ACME);
    expect(r.status).toBe("source_states");
  });
  it("checks phone digits and ownership words", () => {
    expect(verifyAboutFact({ page_id: "pv", quote: "Call (415) 522-0966", field: "phone", value: "415-522-0966" }, pages, ACME).status).toBe("source_states");
    expect(verifyAboutFact({ page_id: "pv", quote: "Call (415) 522-0966", field: "phone", value: "415-999-0000" }, pages, ACME).reason).toBe("value_mismatch");
    expect(verifyAboutFact({ page_id: "pv", quote: "We are a family-owned company", field: "ownership", value: "family-owned", ownership_type: "independent" }, pages, ACME).status).toBe("source_states");
    expect(verifyAboutFact({ page_id: "pv", quote: "We are a family-owned company", field: "ownership", value: "PE", ownership_type: "pe_backed" }, pages, ACME).reason).toBe("value_mismatch");
  });
});
