/**
 * All tunable numbers live here: scoring weights, prices, per-call bounds, limits.
 * Prices are list prices in USD and are planning inputs only; api_usage rows record
 * the real token counts so costs can be recomputed.
 */

/** Groq-hosted OpenAI open-weight models. 120b extracts facts; 20b does the lighter calls. */
export const MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
export const LIGHT_MODEL = process.env.GROQ_LIGHT_MODEL || "openai/gpt-oss-20b";

export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  // USD per million tokens (Groq list prices; reasoning tokens bill as output)
  "openai/gpt-oss-120b": { input: 0.15, output: 0.6, cacheRead: 0.075 },
  "openai/gpt-oss-20b": { input: 0.075, output: 0.3, cacheRead: 0.0375 },
};

/** Tavily: 1 credit per basic search, 1 credit per 5 successful basic extractions. */
export const TAVILY_CREDIT_USD = 0.008;
export const SEARCH_PRICE_USD = TAVILY_CREDIT_USD;

export function priceFor(model: string) {
  // Unknown model: price it high so limits stay safe.
  return PRICES[model] ?? { input: 1, output: 4, cacheRead: 1 };
}

export const BOUNDS = {
  // max_completion_tokens includes reasoning tokens for gpt-oss, so these are larger than
  // the visible JSON needs.
  parse: { max_tokens: 3000, timeoutMs: 30_000 },
  queries: { max_tokens: 2000, timeoutMs: 30_000 },
  discoveryExtract: { max_tokens: 6000, timeoutMs: 45_000 },
  companyExtract: { max_tokens: 10_000, timeoutMs: 60_000 },
  discoverySearches: 4,
  discoveryResultsPerSearch: 8,
  companySearches: 1,
  companyResultsPerSearch: 5,
  /** Pages fetched per company: homepage, one about/contact page, one search result. */
  companyPageFetches: 3,
  fetchTimeoutMs: 15_000,
  fetchMaxBytes: 2_000_000,
  pdfMaxBytes: 15_000_000,
  /** Pages read from the front of a PDF. */
  pdfPages: 60,
  /** A page with less text than this is treated as unread, and other ways of reading it are tried. */
  thinChars: 300,
  /** Stored page text cap. */
  pageTextChars: 40_000,
  /** Per-page text sent to the extraction model (keeps a company within Groq TPM limits). */
  extractPageChars: 12_000,
};

/**
 * Groq tokens-per-minute limit for the key's tier (free tier: 8,000 on gpt-oss). Every prompt
 * is sized to fit inside it, and companies run one at a time when it is low.
 */
export function groqTpm(): number {
  const v = Number(process.env.GROQ_TPM_LIMIT);
  return Number.isFinite(v) && v > 0 ? v : 8_000;
}

/** Characters of untrusted web text one call may carry, leaving room for the prompt. */
export function inputCharBudget(promptChars: number): number {
  const tokens = Math.floor(groqTpm() * 0.55); // headroom: TPM also counts output tokens
  return Math.max(2_000, Math.floor(tokens * 3.2) - promptChars);
}

export const RUNTIME = {
  /** Override with REQUEST_DEADLINE_MS (e.g. to test that a deadline stops cleanly). */
  get requestDeadlineMs() {
    return num("REQUEST_DEADLINE_MS", 240_000);
  },
  minTimeToStartCompanyMs: 90_000,
  batchSize: 3,
  get concurrency() {
    return groqTpm() < 30_000 ? 1 : 3;
  },
  retryBackoffMs: [2_000, 6_000],
  batchLeaseMs: 300_000,
};

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const LIMITS = {
  get runCompanies() {
    return num("RUN_COMPANY_LIMIT", 12);
  },
  get runSearches() {
    return num("RUN_SEARCH_LIMIT", 25);
  },
  get runSpendUsd() {
    return num("RUN_SPEND_LIMIT_USD", 3);
  },
  get dailySpendUsd() {
    return num("DAILY_SPEND_LIMIT_USD", 10);
  },
  get dailySearches() {
    return num("DAILY_SEARCH_LIMIT", 100);
  },
  newRunsPerWindow: 3,
  newRunsWindowMs: 10 * 60_000,
};

export const WEIGHTS = {
  size: { max: 35, confirmed: 35, weak: 15, modeled: 12, thirdParty: 10, estimated: 6 },
  industry: { max: 25, match: 25, adjacent: 12 },
  location: { max: 15, hq: 15, operating: 8 },
  evidence: { max: 15, byDomains: [0, 4, 9, 15] as const },
  ownership: { max: 10, preferred: 10, neutral: 5, avoid: 0 },
};

export const STALE_YEARS = 3;
export const CONFLICT_RATIO = 0.25;
export const FUZZY_MERGE_THRESHOLD = 92;
export const FUZZY_FLAG_THRESHOLD = 85;
