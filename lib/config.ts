/**
 * All tunable numbers live here: scoring weights, prices, per-call bounds, limits.
 * Prices are list prices in USD and are planning inputs only; api_usage rows record
 * the real token counts so costs can be recomputed.
 */

export type AiProvider = "groq" | "openai" | "anthropic" | "local";

/** Which service answers model calls. "local" is any server that speaks OpenAI's chat format (Ollama, vLLM, LM Studio...). */
export function aiProvider(): AiProvider {
  const p = (process.env.AI_PROVIDER || "groq").toLowerCase();
  return p === "openai" || p === "anthropic" || p === "local" ? p : "groq";
}

/** What still has to be set before model calls work, in words an admin can act on. Null when ready. */
export function aiSetupProblem(): string | null {
  const given = process.env.AI_PROVIDER;
  if (given && given.toLowerCase() !== aiProvider()) return "AI_PROVIDER must be groq, openai, anthropic or local.";
  const need = { groq: ["GROQ_API_KEY"], openai: ["OPENAI_API_KEY", "AI_MODEL"], anthropic: ["ANTHROPIC_API_KEY", "AI_MODEL"], local: ["AI_BASE_URL", "AI_MODEL"] }[aiProvider()];
  const missing = need.filter((k) => !process.env[k]);
  return missing.length ? `The AI model isn't set up. Ask your admin to set ${missing.join(" and ")}.` : null;
}

/** MODEL extracts facts; LIGHT_MODEL does the lighter calls. Only Groq has defaults: elsewhere the choice sets your bill. */
const groq = aiProvider() === "groq";
export const MODEL = process.env.AI_MODEL || (groq && process.env.GROQ_MODEL) || (groq ? "openai/gpt-oss-120b" : "");
export const LIGHT_MODEL = process.env.AI_LIGHT_MODEL || (groq && process.env.GROQ_LIGHT_MODEL) || (groq && !process.env.AI_MODEL ? "openai/gpt-oss-20b" : MODEL);

export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  // USD per million tokens (Groq list prices; reasoning tokens bill as output)
  "openai/gpt-oss-120b": { input: 0.15, output: 0.6, cacheRead: 0.075 },
  "openai/gpt-oss-20b": { input: 0.075, output: 0.3, cacheRead: 0.0375 },
};

/** Tavily: 1 credit per basic search, 1 credit per 5 successful basic extractions. */
export const TAVILY_CREDIT_USD = 0.008;
export const SEARCH_PRICE_USD = TAVILY_CREDIT_USD;

/** "input/output" in USD per million tokens, e.g. AI_PRICE=0.5/1.5 */
function envPrice(name: string) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(process.env[name] ?? "");
  return m ? { input: Number(m[1]), output: Number(m[2]), cacheRead: Number(m[1]) } : null;
}

export function priceFor(model: string) {
  if (model === "tavily") return { input: 0, output: 0, cacheRead: 0 };
  // The service may answer with a longer name than the one asked for (a dated version).
  const light = LIGHT_MODEL !== MODEL && !!LIGHT_MODEL && model.startsWith(LIGHT_MODEL) && !(MODEL.length > LIGHT_MODEL.length && model.startsWith(MODEL));
  const known = (light ? envPrice("AI_LIGHT_PRICE") : null) ?? envPrice("AI_PRICE") ?? PRICES[model];
  if (known) return known;
  if (aiProvider() === "local") return { input: 0, output: 0, cacheRead: 0 };
  // Unknown model: price it high so the spend caps stay safe.
  return { input: 10, output: 50, cacheRead: 10 };
}

/** How long one model call may take. A model on your own machine can need minutes where a hosted one needs seconds. */
const modelTimeout = (hosted: number) => num("AI_TIMEOUT_MS", aiProvider() === "local" ? 600_000 : hosted);

export const BOUNDS = {
  // max_completion_tokens includes reasoning tokens for gpt-oss, so these are larger than
  // the visible JSON needs.
  parse: {
    max_tokens: 3000,
    get timeoutMs() {
      return modelTimeout(30_000);
    },
  },
  queries: {
    max_tokens: 2000,
    get timeoutMs() {
      return modelTimeout(30_000);
    },
  },
  discoveryExtract: {
    max_tokens: 6000,
    get timeoutMs() {
      return modelTimeout(45_000);
    },
  },
  companyExtract: {
    max_tokens: 10_000,
    get timeoutMs() {
      return modelTimeout(60_000);
    },
  },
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
  /** Per-page text sent to the extraction model (keeps a company within the token limits). */
  extractPageChars: 12_000,
};

/**
 * Tokens per minute the key allows (Groq's free tier: 8,000). Every prompt is sized to fit inside
 * it, and companies run one at a time when it is low. For a local model, its context size is the limit.
 */
export function tokensPerMinute(): number {
  const p = aiProvider();
  return num("AI_TPM_LIMIT", p === "groq" ? num("GROQ_TPM_LIMIT", 8_000) : p === "local" ? 16_000 : 200_000);
}

/** Characters of untrusted web text one call may carry, leaving room for the prompt. */
export function inputCharBudget(promptChars: number): number {
  const tokens = Math.floor(tokensPerMinute() * 0.55); // headroom: TPM also counts output tokens
  return Math.max(2_000, Math.floor(tokens * 3.2) - promptChars);
}

export const RUNTIME = {
  /** Override with REQUEST_DEADLINE_MS (e.g. to test that a deadline stops cleanly). */
  get requestDeadlineMs() {
    return num("REQUEST_DEADLINE_MS", aiProvider() === "local" ? 900_000 : 240_000);
  },
  /** Room for one full model call, so a batch never starts a company it would have to throw away. */
  get minTimeToStartCompanyMs() {
    return Math.min(BOUNDS.companyExtract.timeoutMs + 30_000, this.requestDeadlineMs - 1_000);
  },
  batchSize: 3,
  get concurrency() {
    return tokensPerMinute() < 30_000 ? 1 : 3;
  },
  retryBackoffMs: [2_000, 6_000],
  get batchLeaseMs() {
    return Math.max(300_000, this.requestDeadlineMs + 60_000);
  },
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
