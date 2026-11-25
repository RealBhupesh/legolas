import type { CompanyFact, CompanyIdentity, Criteria, FinancialFact, Page } from "@/lib/types";

let n = 0;
export const id = (p = "id") => `${p}${++n}`;

export const ACME: CompanyIdentity = {
  id: "c1",
  display_name: "Acme Heating & Air",
  aliases: ["Acme HVAC"],
  primary_domain: "acmehvac.com",
};

export function page(partial: Partial<Page> & { id: string; text: string }): Page {
  return {
    url: "https://www.acmehvac.com/about",
    registrable_domain: "acmehvac.com",
    content_type: "text/html",
    text_status: "ok",
    retrieved_at: "2026-11-25T00:00:00Z",
    source_date: null,
    ...partial,
  };
}

export function pagesMap(...ps: Page[]): Map<string, Page> {
  return new Map(ps.map((p) => [p.id, p]));
}

export function criteria(partial: Partial<Criteria> = {}): Criteria {
  return {
    industry_key: "hvac",
    industry_keywords: ["hvac", "heating", "air conditioning"],
    synonyms: ["heating and cooling", "furnace"],
    adjacent_keywords: ["plumbing"],
    geography: { description: "US", country: "US", states: [] },
    geography_required: false,
    size_metric: "ebitda",
    size_min: 2_000_000,
    size_max: 10_000_000,
    currency: "USD",
    size_required: true,
    ownership: {
      independent: "preferred",
      pe_backed: "neutral",
      vc_backed: "neutral",
      subsidiary: "neutral",
      public: "neutral",
      employee_owned: "neutral",
      unknown: "neutral",
    },
    ...partial,
  };
}

export function fin(partial: Partial<FinancialFact>): FinancialFact {
  return {
    id: id("f"),
    company_id: ACME.id,
    entity_name_in_source: "Acme Heating & Air",
    metric: "ebitda",
    adjusted: false,
    value_low: 5_000_000,
    value_high: 5_000_000,
    currency: "USD",
    original_text: "$5M",
    period_type: "annual",
    fiscal_year: 2025,
    as_of_date: null,
    source_date: null,
    source_type: "company_reported",
    source_type_suggested: null,
    source_type_from_model: false,
    page_id: "p1",
    source_url: "https://www.acmehvac.com/about",
    quote: "",
    verification_status: "source_states",
    verification_reason: null,
    stale: false,
    undated: false,
    conflict: false,
    derivation: null,
    ...partial,
  };
}

export function fact(partial: Partial<CompanyFact>): CompanyFact {
  return {
    id: id("cf"),
    company_id: ACME.id,
    page_id: "p1",
    field: "service",
    value: "",
    ownership_type: null,
    quote: "",
    verification_status: "source_states",
    verification_reason: null,
    ...partial,
  };
}
