import { approxEqual, normalizeMoneyDashContext, parseMoney, type MoneyFigure } from "./money";
import { verifyPeriodEvidence, type PeriodEvidence } from "./period";
import { locateQuote, normalizeForMatch, normalizeName, textNamesCompany, type QuoteBoundary } from "./text";
import type {
  CompanyIdentity,
  FactField,
  OwnershipType,
  Metric,
  Page,
  SourceType,
  VerificationReason,
  VerificationStatus,
} from "./types";

/**
 * Verification answers one narrow question: does the page the code fetched actually
 * state this value, for this metric, about this company? A pass means "Source states",
 * never "true".
 */

export interface VerifyResult {
  status: VerificationStatus;
  reason: VerificationReason | null;
}

const PASS: VerifyResult = { status: "source_states", reason: null };
const fail = (reason: VerificationReason): VerifyResult => ({ status: "unverified", reason });

export const METRIC_WORDS: Record<Metric, RegExp[]> = {
  revenue: [/\brevenues?\b/, /\bsales\b/, /\bturnover\b/],
  ebitda: [/\bebitda\b/],
  sde: [/\bsde\b/, /\bseller'?s discretionary earnings\b/, /\bowner'?s? earnings\b/],
  net_income: [/\bnet income\b/, /\bnet profits?\b/],
};
/** "cash flow" counts as SDE only on broker listings. */
const SDE_BROKER_WORDS = [/\bcash flow\b/];

function metricWordsFor(metric: Metric, sourceType: SourceType | null): RegExp[] {
  if (metric === "sde" && sourceType === "broker_listing") return [...METRIC_WORDS.sde, ...SDE_BROKER_WORDS];
  return METRIC_WORDS[metric];
}

function mentionsMetric(text: string, metric: Metric, sourceType: SourceType | null): boolean {
  return metricWordsFor(metric, sourceType).some((re) => re.test(text));
}

function metricsIn(text: string, sourceType: SourceType | null): Metric[] {
  return (Object.keys(METRIC_WORDS) as Metric[]).filter((metric) => mentionsMetric(text, metric, sourceType));
}

// In a mixed-metric sentence, do not attach a number to a label just because both
// are nearby. Recognize only tight local forms such as "EBITDA of $4M" or "$4M in EBITDA".
const METRIC_BEFORE_FIGURE = /^\s*(?:(?:[:=]|(?:of|was|were|at|reached|totaled|totalled|stood at|amounted to)\b)\s*)?(?:(?:about|around|approximately|roughly|between)\s+)?/;
const FIGURE_BEFORE_METRIC = /\s+(?:in|of)\s+$/;

function figureMatches(figure: MoneyFigure, low: number, high: number): boolean {
  return approxEqual(figure.low, low) && approxEqual(figure.high, high);
}

function hasLocalMetricBinding(quote: string, fact: FinancialClaim, sourceType: SourceType | null): boolean {
  const matches = (f: MoneyFigure) => figureMatches(f, fact.value_low, fact.value_high);
  for (const word of metricWordsFor(fact.metric, sourceType)) {
    for (const label of quote.matchAll(new RegExp(word.source, "g"))) {
      const after = quote.slice(label.index + label[0].length).replace(METRIC_BEFORE_FIGURE, "");
      const next = parseMoney(after)[0];
      if (next && after.startsWith(next.original_text) && matches(next)) return true;

      const beforeLabel = quote.slice(0, label.index);
      if (!FIGURE_BEFORE_METRIC.test(beforeLabel)) continue;
      const before = beforeLabel.replace(FIGURE_BEFORE_METRIC, "");
      const prev = parseMoney(before).at(-1);
      if (prev && before.endsWith(prev.original_text) && matches(prev)) return true;
    }
  }
  return false;
}

function metricCheck(fact: FinancialClaim, sentence: string, sourceType: SourceType | null): VerifyResult | null {
  const { quote, metric } = fact;
  const q = normalizeFinancialQuote(quote);
  const quotedMetrics = metricsIn(q, sourceType);
  if (quotedMetrics.length && !quotedMetrics.includes(metric)) return fail("metric_mismatch");
  if (quotedMetrics.length > 1) return fail("ambiguous_metric");

  const sentenceMetrics = metricsIn(sentence, sourceType);
  if (!sentenceMetrics.includes(metric) && !quotedMetrics.includes(metric)) return fail("metric_mismatch");
  if (sentenceMetrics.length > 1 && !hasLocalMetricBinding(q, fact, sourceType)) {
    return fail("ambiguous_metric");
  }
  return null;
}

const OTHER_BUSINESS_RE = /\b([a-z][a-z0-9&'.-]*(?:\s+[a-z][a-z0-9&'.-]*){0,4})\s+(inc|llc|corp|corporation|ltd|company|co)\b\.?/g;

/** Generic words that often precede "company" without naming a business. */
const GENERIC = new Set(
  "a an the our your their this that its his her my one each every any family owned operated local small service services best trusted top leading full independent same parent holding management of by at with and from for to in on is are was were be we us as or".split(
    " ",
  ),
);

/** Names of businesses mentioned with a legal suffix that are not this company. */
function namesAnotherBusiness(sentence: string, names: string[]): boolean {
  const own = [...new Set(names.map(normalizeName).filter(Boolean))];
  for (const m of sentence.matchAll(OTHER_BUSINESS_RE)) {
    const tokens = normalizeName(m[1]).split(" ").filter(Boolean);
    // Keep only the trailing run of non-generic tokens: "proud of acme heating inc" -> "acme heating";
    // "mark this company" -> nothing.
    const tail: string[] = [];
    for (let i = tokens.length - 1; i >= 0 && tail.length < 4 && !GENERIC.has(tokens[i]); i--) tail.unshift(tokens[i]);
    if (tail.length === 0) continue;
    const candidate = tail.join(" ");
    const matchesOwn = own.some((n) => candidate === n || candidate.endsWith(` ${n}`) || n.endsWith(candidate));
    if (!matchesOwn) return true;
  }
  return false;
}

export function companyCheck(
  quote: string,
  sentence: string,
  page: Page,
  company: CompanyIdentity,
  entityNameInSource?: string,
): boolean {
  const names = [company.display_name, ...company.aliases].filter(Boolean);
  const q = normalizeForMatch(quote);
  if (entityNameInSource && entityNameInSource.trim()) {
    // If the source names an entity explicitly, it must be this company.
    const ent = normalizeForMatch(entityNameInSource);
    if (!textNamesCompany(ent, names) && !names.some((n) => normalizeName(n) === normalizeName(entityNameInSource))) {
      return false;
    }
  }
  if (textNamesCompany(q, names) || textNamesCompany(sentence, names)) return true;
  const ownDomain =
    company.primary_domain !== null && page.registrable_domain !== null && page.registrable_domain === company.primary_domain;
  if (ownDomain && !namesAnotherBusiness(sentence, names)) return true;
  return false;
}

interface BaseFactInput {
  page_id: string | null;
  quote: string;
}

function baseChecks(
  fact: BaseFactInput,
  pages: Map<string, Page>,
  accepts?: QuoteBoundary,
  normalize?: (text: string) => string,
): { result: VerifyResult } | { page: Page; sentence: string } {
  const page = fact.page_id ? pages.get(fact.page_id) : undefined;
  if (!page || (!page.text && page.text_status !== "unsupported_format")) return { result: fail("no_page") };
  if (page.text_status === "unsupported_format" || !isSupportedContentType(page.content_type)) {
    return { result: { status: "unsupported_format", reason: "unsupported_format" } };
  }
  const located = locateQuote(page.text, fact.quote, accepts, normalize);
  if (!located) return { result: fail("quote_not_found") };
  return { page, sentence: located.sentence };
}

export function isSupportedContentType(ct: string): boolean {
  const c = ct.toLowerCase();
  return c.startsWith("text/html") || c.startsWith("text/plain") || c === "text";
}

export interface FinancialClaim extends BaseFactInput {
  metric: Metric;
  value_low: number;
  value_high: number;
  entity_name_in_source?: string;
  fiscal_year?: number | string | null;
  as_of_date?: string | null;
}

function normalizeFinancialQuote(text: string): string {
  return normalizeForMatch(normalizeMoneyDashContext(text));
}

// A literal substring is not enough when the excerpt starts/ends inside the original amount.
const AMOUNT_TAIL = /^(?:[a-z0-9]|[.,]\d|\s+(?:thousand|million|billion|mil|mm|mn|bn|k|m|b)\b)/;
const RANGE_TAIL = /^\s*(?:-|to\b)\s*(?:(?:us\s?|ca?\s?|a\s?)?\$|[€£]|(?:usd|cad|aud|eur|gbp)\s*)?\s*\d/;
// "and 12 employees" is not a range. After "and" require the second endpoint to look like money.
const MONEY_AFTER_AND = /^\s+and\s+(?:(?:(?:us\s?|ca?\s?|a\s?)?\$|[€£]|(?:usd|cad|aud|eur|gbp)\s*)\s*\d|\d[\d,.]*\s*(?:thousand|million|billion|mil|mm|mn|bn|k|m|b)\b)/;
const RANGE_HEAD = /(?:\s*-\s*|\s+(?:to|and)\s+)$/;

function followsRangeStart(before: string): boolean {
  const sep = before.match(RANGE_HEAD);
  if (!sep) return false;
  const left = before.slice(0, -sep[0].length).trimEnd();
  const preceding = parseMoney(left).at(-1);
  return preceding !== undefined && left.endsWith(normalizeForMatch(preceding.original_text));
}

function cutsAmountHead(q: string, before: string): boolean {
  if (/[+-]\s*$/.test(before)) return true;
  if (/^\d/.test(q) && /(?:\d[.,]?|[$€£]\s*|\b(?:usd|cad|aud|eur|gbp)\s*)$/.test(before)) return true;
  if (/^\$/.test(q) && /\b(?:us|ca|a|c)$/.test(before)) return true;
  return followsRangeStart(before);
}

/** Verify the amount and reporting period separately; an undated amount can still be stated. */
export function verifyFinancialEvidence(
  fact: FinancialClaim,
  pages: Map<string, Page>,
  company: CompanyIdentity,
  sourceType: SourceType | null,
): VerifyResult & PeriodEvidence {
  const withoutDate = (v: VerifyResult): VerifyResult & PeriodEvidence => ({ ...v, fiscal_year: null, as_of_date: null });
  const figures = parseMoney(fact.quote).filter((f) => figureMatches(f, fact.value_low, fact.value_high));
  const q = normalizeFinancialQuote(fact.quote);
  const amounts = figures.map((f) => normalizeFinancialQuote(f.original_text));
  const beginsWithAmount = amounts.some((amount) => q.startsWith(amount));
  const endsWithAmount = amounts.some((amount) => q.endsWith(amount));
  const unsigned = fact.value_low >= 0 && fact.value_high >= 0;
  let clipped = false;
  const base = baseChecks(fact, pages, (before, after) => {
    const clippedParenthesis = unsigned && ((beginsWithAmount && /\(\s*$/.test(before)) ||
      (endsWithAmount && /^\s*\)/.test(after)));
    if (clippedParenthesis || (beginsWithAmount && cutsAmountHead(q, before)) ||
        (endsWithAmount && (AMOUNT_TAIL.test(after) || RANGE_TAIL.test(after) || MONEY_AFTER_AND.test(after)))) {
      clipped = true;
      return false;
    }
    return true;
  }, normalizeFinancialQuote);
  if ("result" in base) return withoutDate(clipped ? fail("partial_money_quote") : base.result);
  if (figures.length === 0) return withoutDate(fail("value_mismatch"));
  const mismatch = metricCheck(fact, base.sentence, sourceType);
  if (mismatch) return withoutDate(mismatch);
  if (!companyCheck(fact.quote, base.sentence, base.page, company, fact.entity_name_in_source)) {
    return withoutDate(fail("entity_mismatch"));
  }
  return { ...PASS, ...verifyPeriodEvidence(fact.quote, base.sentence, fact.fiscal_year, fact.as_of_date) };
}

/** Amount-only verification for callers that do not use reporting dates. */
export function verifyFinancialFact(
  fact: FinancialClaim, pages: Map<string, Page>, company: CompanyIdentity, sourceType: SourceType | null,
): VerifyResult {
  const { status, reason } = verifyFinancialEvidence(fact, pages, company, sourceType);
  return { status, reason };
}

/** About facts (services, address, ownership...): page, format, quote and company checks. */
export function verifyAboutFact(
  fact: BaseFactInput & { field?: FactField; value?: string; ownership_type?: OwnershipType | null },
  pages: Map<string, Page>,
  company: CompanyIdentity,
): VerifyResult {
  const base = baseChecks(fact, pages);
  if ("result" in base) return base.result;
  if (fact.field && !aboutValueSupported(fact.field, fact.value ?? "", fact.ownership_type ?? null, fact.quote)) {
    return fail("value_mismatch");
  }
  if (!companyCheck(fact.quote, base.sentence, base.page, company)) return fail("entity_mismatch");
  return PASS;
}

const OWNERSHIP_WORDS: Record<OwnershipType, RegExp | null> = {
  independent: /\b(family[- ]owned|family[- ]run|family[- ]operated|family business|founder|owner[- ]operated|locally owned|independently owned|independent|privately owned|owned and operated|third[- ]generation|second[- ]generation)\b/,
  pe_backed: /\b(private equity|portfolio company|backed by|partnered with|investment from|capital partners|equity partners|recapitali[sz]ation|platform)\b/,
  vc_backed: /\b(venture|series [a-e]|seed round|vc[- ]backed|raised)\b/,
  subsidiary: /\b(subsidiary|a division of|division of|acquired|acquires|acquisition|part of|owned by)\b/,
  public: /\b(nyse|nasdaq|publicly traded|public company|ticker|tsx|lse)\b/,
  employee_owned: /\b(employee[- ]owned|esop|employee ownership)\b/,
  unknown: null,
};

/**
 * The value the model reports must come from its own quote, so a real but unrelated quote
 * cannot carry an invented phone, address or ownership type.
 */
export function aboutValueSupported(field: FactField, value: string, ownership: OwnershipType | null, quote: string): boolean {
  const q = normalizeForMatch(quote);
  if (field === "phone") {
    const digits = value.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    return digits.length >= 7 && quote.replace(/\D/g, "").includes(digits);
  }
  if (field === "hq_address" || field === "operating_location") {
    const tokens = normalizeForMatch(value)
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(" ")
      .filter((t) => t.length >= 2 && !["st", "street", "ave", "avenue", "rd", "road", "suite", "ste", "and", "the", "of"].includes(t));
    if (tokens.length === 0) return false;
    const hay = ` ${q.replace(/[^a-z0-9 ]+/g, " ")} `;
    const present = tokens.filter((t) => hay.includes(` ${t} `)).length;
    return present / tokens.length >= 0.6;
  }
  if (field === "ownership") {
    if (!ownership || ownership === "unknown") return true;
    return OWNERSHIP_WORDS[ownership]?.test(q) ?? false;
  }
  return true; // description and service: scoring reads only the quote
}
