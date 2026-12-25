import type { FactsExtraction } from "./ai/schemas";
import { applyFinancialFlags } from "./financial";
import { parseMoney } from "./money";
import { classifySource, currencyFor } from "./sources";
import { verifyAboutFact, verifyFinancialEvidence } from "./verify";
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
    // Smaller models often copy a phone or service into the value and leave the quote out. The value is
    // then checked as the quote, just as strictly. Ownership is a judgment, so it always needs its own quote.
    const quote = f.quote.trim() || (f.field === "ownership" ? "" : f.value);
    const v = verifyAboutFact({ page_id: pageId, quote, field: f.field, value: f.value, ownership_type: ownership }, pages, company);
    return {
      id: newId(),
      company_id: company.id,
      page_id: pageId,
      field: f.field,
      value: f.value,
      ownership_type: ownership,
      quote,
      verification_status: v.status,
      verification_reason: v.reason,
    };
  });

  // Smaller models fill in "not stated" as $0, or give an amount with no text behind it. Neither is a figure.
  const claims = ex.financial_facts.filter((f) => Math.max(f.value_low, f.value_high) > 0 && /\d/.test(f.quote));
  const financial: FinancialFact[] = claims.map((f) => {
    const pageId = localToPageId.get(f.page_id) ?? f.page_id;
    const page = pages.get(pageId);
    const { sourceType, fromModel } = classifySource(page, company, f.quote, f.source_type_suggestion as SourceType);
    const v = verifyFinancialEvidence(
      {
        page_id: pageId,
        quote: f.quote,
        metric: f.metric,
        value_low: f.value_low,
        value_high: f.value_high,
        entity_name_in_source: f.entity_name_in_source,
        fiscal_year: f.fiscal_year,
        as_of_date: f.as_of_date,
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
      fiscal_year: v.fiscal_year,
      as_of_date: v.as_of_date,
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
