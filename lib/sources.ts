import { BROKER_DOMAINS, THIRD_PARTY_DATA_DOMAINS } from "./domains";
import { locateQuote, normalizeForMatch, textNamesCompany } from "./text";
import type { CompanyIdentity, Page, SourceType } from "./types";

const ATTRIBUTION_RE =
  /\b(said|says|reported|reports|announced|announces|according to|told|disclosed|stated|posted|generated|generates|recorded|achieved)\b/;

/**
 * Source type is set by code where possible:
 *  - company's own domain         -> company_reported
 *  - business-for-sale domain     -> broker_listing
 *  - company-profile data domain  -> third_party_estimate
 *  - other publication            -> news_report when the quote attributes the figure to the
 *                                    company or its owner
 * Otherwise code has no answer; the model's suggestion is used and flagged (fromModel=true).
 */
export function classifySource(
  page: Page | undefined,
  company: CompanyIdentity,
  quote: string,
  suggested: SourceType | null,
): { sourceType: SourceType; fromModel: boolean } {
  if (!page || !page.registrable_domain) {
    return { sourceType: "unknown", fromModel: false };
  }
  const d = page.registrable_domain;
  if (company.primary_domain && d === company.primary_domain) return { sourceType: "company_reported", fromModel: false };
  if (BROKER_DOMAINS.has(d)) return { sourceType: "broker_listing", fromModel: false };
  if (THIRD_PARTY_DATA_DOMAINS.has(d)) return { sourceType: "third_party_estimate", fromModel: false };

  const sentence = locateQuote(page.text, quote)?.sentence ?? normalizeForMatch(quote);
  const names = [company.display_name, ...company.aliases];
  const namesCompany = textNamesCompany(sentence, names) || /\b(owner|founder|ceo|president)\b/.test(sentence);
  if (namesCompany && ATTRIBUTION_RE.test(sentence)) return { sourceType: "news_report", fromModel: false };

  // Code has no rule: use the model's suggestion if it is one we accept here, and flag it.
  if (suggested && suggested !== "our_calculation" && suggested !== "company_reported") {
    return { sourceType: suggested, fromModel: suggested !== "unknown" };
  }
  return { sourceType: "unknown", fromModel: false };
}

/** Currency by code: "$" counts as USD only on a US page; otherwise whatever the symbol says. */
export function currencyFor(parsedCurrency: string | null, page: Page | undefined, companyState: string | null): string {
  if (!parsedCurrency) return "unknown";
  if (parsedCurrency !== "USD") return parsedCurrency;
  const tld = page?.registrable_domain?.split(".").pop() ?? "";
  const nonUsTld = tld.length === 2 && tld !== "us";
  if (nonUsTld && !companyState) return "unknown";
  return "USD";
}
