/**
 * All tunable numbers live here: scoring weights, prices, per-call bounds, limits.
 * Prices are list prices in USD and are planning inputs only; api_usage rows record
 * the real token counts so costs can be recomputed.
 */

export const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
export const EXTRACT_MODEL = process.env.CLAUDE_EXTRACT_MODEL || MODEL;

// Basic tool versions, per PLAN.md. Newer dynamic-filtering versions exist; adopt only
// if the spike shows a clear gain.
export const WEB_SEARCH_TOOL = "web_search_20250305" as const;
export const WEB_FETCH_TOOL = "web_fetch_20250910" as const;

export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  // USD per million tokens
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
};
export const SEARCH_PRICE_USD = 10 / 1000; // $10 per 1,000 searches

export function priceFor(model: string) {
  // Unknown model: price it like the most expensive known one so limits stay safe.
  return PRICES[model] ?? { input: 4, output: 20, cacheRead: 0.2 };
}

export const BOUNDS = {
  parse: { max_tokens: 800, timeoutMs: 20_000 },
  discoveryGather: { max_tokens: 2000, timeoutMs: 90_000, searchMaxUses: 4, fetchMaxUses: 2 },
  discoveryExtract: { max_tokens: 3000, timeoutMs: 45_000 },
  companyGather: { max_tokens: 2000, timeoutMs: 90_000, searchMaxUses: 1, fetchMaxUses: 3 },
  companyExtract: { max_tokens: 3000, timeoutMs: 45_000 },
  maxContentTokens: 6000,
  pageTextChars: 40_000,
  /** At most this many pause_turn continuations per gather. */
  maxPauseTurns: 3,
};

/** Worst-case input tokens per call, used only for the pre-call limit check. */
export const WORST_CASE_INPUT_TOKENS = {
  parse: 3_000,
  discoveryGather: 90_000,
  companyGather: 70_000,
};

export const RUNTIME = {
  requestDeadlineMs: 240_000,
  minTimeToStartCompanyMs: 90_000,
  batchSize: 3,
  concurrency: 3,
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
  size: { max: 35, confirmed: 35, weak: 15, modeled: 12, thirdParty: 10 },
  industry: { max: 25, match: 25, adjacent: 12 },
  location: { max: 15, hq: 15, operating: 8 },
  evidence: { max: 15, byDomains: [0, 4, 9, 15] as const },
  ownership: { max: 10, preferred: 10, neutral: 5, avoid: 0 },
};

export const STALE_YEARS = 3;
export const CONFLICT_RATIO = 0.25;
export const FUZZY_MERGE_THRESHOLD = 92;
export const FUZZY_FLAG_THRESHOLD = 85;
