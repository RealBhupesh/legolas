import type { FactsExtraction } from "./ai/schemas";
import { applyFinancialFlags } from "./financial";
import { parseMoney } from "./money";
import { classifySource, currencyFor } from "./sources";
import { verifyAboutFact, verifyFinancialFact } from "./verify";
import type { CompanyFact, CompanyIdentity, FinancialFact, OwnershipType, Page, SourceType } from "./types";

/**
 * Turn a validated extraction into fact rows. Everything that matters for scoring (status,
 * source type, currency, flags) is decided here by code; the model only proposes claims
 * and quotes.
 */
export function evaluateExtraction(
  ex: FactsExtraction,
  pages: Map<string, Page>,
  /** Maps the model's local page ids (p1, p2...) to stored page ids. */
  localToPageId: Map<string, string>,
  company: CompanyIdentity,
  companyState: string | null,
  newId: () => string,
  today: Date,
): { facts: CompanyFact[]; financial: FinancialFact[] } {
  const facts: CompanyFact[] = ex.facts.map((f) => {
    const pageId = localToPageId.get(f.page_id) ?? f.page_id;
    const ownership: OwnershipType | null =
      f.field === "ownership" && f.ownership_type !== "not_applicable" ? f.ownership_type : null;
    const v = verifyAboutFact({ page_id: pageId, quote: f.quote, field: f.field, value: f.value, ownership_type: ownership }, pages, company);
    return {
      id: newId(),
      company_id: company.id,
      page_id: pageId,
      field: f.field,
      value: f.value,
      ownership_type: ownership,
      quote: f.quote,
      verification_status: v.status,
      verification_reason: v.reason,
    };
  });

  const financial: FinancialFact[] = ex.financial_facts.map((f) => {
    const pageId = localToPageId.get(f.page_id) ?? f.page_id;
    const page = pages.get(pageId);
    const { sourceType, fromModel } = classifySource(page, company, f.quote, f.source_type_suggestion as SourceType);
    const v = verifyFinancialFact(
      {
        page_id: pageId,
        quote: f.quote,
        metric: f.metric,
        value_low: f.value_low,
        value_high: f.value_high,
        entity_name_in_source: f.entity_name_in_source,
      },
      pages,
      company,
      sourceType,
    );
    // Currency comes from the quote's own marker, never from the model.
    const parsed = parseMoney(f.quote).find(
      (m) => Math.abs(m.low - f.value_low) <= Math.max(1, f.value_low * 0.01),
    );
    const currency = currencyFor(parsed?.currency ?? null, page, companyState);
    const fy = /^\d{4}$/.test(f.fiscal_year) ? Number(f.fiscal_year) : null;
    return {
      id: newId(),
      company_id: company.id,
      entity_name_in_source: f.entity_name_in_source,
      metric: f.metric,
      adjusted: f.adjusted,
      value_low: Math.min(f.value_low, f.value_high),
      value_high: Math.max(f.value_low, f.value_high),
      currency,
      original_text: f.original_text,
      period_type: f.period_type,
      fiscal_year: fy,
      as_of_date: /^\d{4}-\d{2}-\d{2}$/.test(f.as_of_date) ? f.as_of_date : null,
      source_date: page?.source_date ?? null,
      source_type: sourceType,
      source_type_suggested: f.source_type_suggestion as SourceType,
      source_type_from_model: fromModel,
      page_id: page ? pageId : null,
      source_url: page?.url ?? null,
      quote: f.quote,
      verification_status: v.status,
      verification_reason: v.reason,
      stale: false,
      undated: false,
      conflict: false,
      derivation: null,
    };
  });

  return { facts, financial: applyFinancialFlags(financial, today) };
}
