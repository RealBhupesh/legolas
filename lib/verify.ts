import { quoteSupportsValue } from "./money";
import { locateQuote, normalizeForMatch, normalizeName, textNamesCompany } from "./text";
import type {
  CompanyIdentity,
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

function otherMetricsIn(text: string, metric: Metric, sourceType: SourceType | null): Metric[] {
  return (Object.keys(METRIC_WORDS) as Metric[]).filter(
    (m) => m !== metric && mentionsMetric(text, m, sourceType),
  );
}

// "net sales" is revenue, not net income; avoid "sales" inside "net income" etc.
function metricCheck(quote: string, sentence: string, metric: Metric, sourceType: SourceType | null): boolean {
  const q = normalizeForMatch(quote);
  const inQuote = mentionsMetric(q, metric, sourceType);
  const othersInQuote = otherMetricsIn(q, metric, sourceType);
  if (inQuote) return true;
  if (othersInQuote.length > 0) return false; // the quote names a different metric
  return mentionsMetric(sentence, metric, sourceType);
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
): { result: VerifyResult } | { page: Page; sentence: string } {
  const page = fact.page_id ? pages.get(fact.page_id) : undefined;
  if (!page || (!page.text && page.text_status !== "unsupported_format")) return { result: fail("no_page") };
  if (page.text_status === "unsupported_format" || !isSupportedContentType(page.content_type)) {
    return { result: { status: "unsupported_format", reason: "unsupported_format" } };
  }
  const located = locateQuote(page.text, fact.quote);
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
}

/** Six checks in order, stopping at the first failure. */
export function verifyFinancialFact(
  fact: FinancialClaim,
  pages: Map<string, Page>,
  company: CompanyIdentity,
  sourceType: SourceType | null,
): VerifyResult {
  const base = baseChecks(fact, pages);
  if ("result" in base) return base.result;
  if (!quoteSupportsValue(fact.quote, fact.value_low, fact.value_high)) return fail("value_mismatch");
  if (!metricCheck(fact.quote, base.sentence, fact.metric, sourceType)) return fail("metric_mismatch");
  if (!companyCheck(fact.quote, base.sentence, base.page, company, fact.entity_name_in_source)) {
    return fail("entity_mismatch");
  }
  return PASS;
}

/** About facts (services, address, ownership...): page, format, quote and company checks. */
export function verifyAboutFact(
  fact: BaseFactInput,
  pages: Map<string, Page>,
  company: CompanyIdentity,
): VerifyResult {
  const base = baseChecks(fact, pages);
  if ("result" in base) return base.result;
  if (!companyCheck(fact.quote, base.sentence, base.page, company)) return fail("entity_mismatch");
  return PASS;
}
