import { LIMITS, SEARCH_PRICE_USD, priceFor } from "./config";

/** The most a single call can cost: its max_uses and max_tokens at list price. */
export interface CallBudget {
  model: string;
  inputTokens: number; // worst-case estimate
  maxTokens: number;
  searchMaxUses: number;
}

export function worstCaseCost(b: CallBudget): number {
  const p = priceFor(b.model);
  return (b.inputTokens * p.input + b.maxTokens * p.output) / 1e6 + b.searchMaxUses * SEARCH_PRICE_USD;
}

export function actualCost(
  model: string,
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null },
  webSearchRequests: number,
): number {
  const p = priceFor(model);
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  // Cache writes billed at 1.25x input (5-minute TTL).
  const tokens = usage.input_tokens * p.input + cacheRead * p.cacheRead + cacheWrite * p.input * 1.25 + usage.output_tokens * p.output;
  return tokens / 1e6 + webSearchRequests * SEARCH_PRICE_USD;
}

export interface SpendSoFar {
  runSpendUsd: number;
  runSearches: number;
  daySpendUsd: number;
  daySearches: number;
}

export interface LimitCheck {
  ok: boolean;
  reason: string | null;
  /** "run" or "daily" — which cap refused the call. */
  scope: "run" | "daily" | null;
}

export function checkCall(spent: SpendSoFar, b: CallBudget, hasRun: boolean): LimitCheck {
  const cost = worstCaseCost(b);
  if (hasRun) {
    if (spent.runSpendUsd + cost > LIMITS.runSpendUsd) {
      return { ok: false, scope: "run", reason: `run spend limit ($${LIMITS.runSpendUsd}) would be crossed` };
    }
    if (spent.runSearches + b.searchMaxUses > LIMITS.runSearches) {
      return { ok: false, scope: "run", reason: `run search limit (${LIMITS.runSearches}) would be crossed` };
    }
  }
  if (spent.daySpendUsd + cost > LIMITS.dailySpendUsd) {
    return { ok: false, scope: "daily", reason: `daily spend limit ($${LIMITS.dailySpendUsd}) reached` };
  }
  if (spent.daySearches + b.searchMaxUses > LIMITS.dailySearches) {
    return { ok: false, scope: "daily", reason: `daily search limit (${LIMITS.dailySearches}) reached` };
  }
  return { ok: true, reason: null, scope: null };
}

export function companyCapReached(companiesInRun: number): boolean {
  return companiesInRun >= LIMITS.runCompanies;
}

export class LimitError extends Error {
  constructor(
    public readonly reason: string,
    public readonly scope: "run" | "daily",
  ) {
    super(`Stopped: ${reason}`);
  }
}

export class DeadlineError extends Error {
  constructor(message = "Stopped: request deadline reached") {
    super(message);
  }
}
