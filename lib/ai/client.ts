import { RUNTIME } from "../config";
import { actualCost, checkCall, DeadlineError, LimitError, worstCaseCost, type CallBudget, type SpendSoFar } from "../limits";
import { askModel, ProviderError, type ModelAnswer, type ModelRequest } from "./providers";

/** Where usage rows go and where spend-so-far comes from. The DB implements it; scripts can stub it. */
export interface UsageStore {
  spent(runId: string | null): Promise<SpendSoFar>;
  record(row: UsageRow): Promise<void>;
}

export interface UsageRow {
  run_id: string | null;
  stage: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_tokens: number;
  /** Tavily search requests. */
  web_search_requests: number;
  /** Pages fetched (by our own fetcher or Tavily extract). */
  web_fetch_requests: number;
  cost_usd: number;
  /** Search and extract fees (Tavily credits), included in cost_usd. */
  search_cost_usd: number;
  outcome: string;
}

export interface CallContext {
  runId: string | null;
  /** Epoch ms by which the whole request must finish. */
  deadline: number;
  usage: UsageStore;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

export const zeroUsage = (ctx: CallContext, stage: string, model: string, outcome: string): UsageRow => ({
  run_id: ctx.runId,
  stage,
  model,
  input_tokens: 0,
  output_tokens: 0,
  cache_tokens: 0,
  web_search_requests: 0,
  web_fetch_requests: 0,
  cost_usd: 0,
  search_cost_usd: 0,
  outcome,
});

/** Calls allowed but not yet recorded, at their worst case. */
const inFlight = new Set<{ runId: string | null; usd: number; searches: number }>();

/**
 * Refuse before spending if the worst case would cross a run or daily cap. Calls run side by
 * side, so each one also counts the calls allowed before it that have not been recorded yet;
 * otherwise several could pass the same check. `fn` must record its usage before it returns.
 */
export async function withBudget<T>(ctx: CallContext, budget: CallBudget, fn: () => Promise<T>): Promise<T> {
  const earlier = [...inFlight];
  const mine = { runId: ctx.runId, usd: worstCaseCost(budget), searches: budget.searchMaxUses };
  inFlight.add(mine);
  try {
    const spent = { ...(await ctx.usage.spent(ctx.runId)) };
    for (const c of earlier) {
      spent.daySpendUsd += c.usd;
      spent.daySearches += c.searches;
      if (ctx.runId && c.runId === ctx.runId) {
        spent.runSpendUsd += c.usd;
        spent.runSearches += c.searches;
      }
    }
    const check = checkCall(spent, budget, ctx.runId !== null);
    if (!check.ok) throw new LimitError(check.reason!, check.scope!);
    if (ctx.deadline - Date.now() <= 1_000) throw new DeadlineError();
    return await fn();
  } finally {
    inFlight.delete(mine);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Every model call goes through here:
 *  1. refuse up front if the call's worst case would cross a run or daily cap;
 *  2. apply min(per-call timeout, remaining request deadline) via AbortController;
 *  3. retry 429 / 5xx at most twice (2 s, then 6 s) if the deadline allows;
 *  4. write an api_usage row for every attempt.
 */
export function callModel(
  ctx: CallContext,
  stage: string,
  req: ModelRequest,
  opts: { timeoutMs: number; budget: CallBudget },
): Promise<ModelAnswer> {
  return withBudget(ctx, opts.budget, () => attemptModel(ctx, stage, req, opts.timeoutMs));
}

async function attemptModel(ctx: CallContext, stage: string, req: ModelRequest, timeoutMs: number): Promise<ModelAnswer> {
  let slow = false;
  for (let attempt = 0; ; attempt++) {
    const remaining = ctx.deadline - Date.now();
    const timeout = Math.min(timeoutMs, remaining - 500);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const onOuterAbort = () => controller.abort();
    ctx.signal?.addEventListener("abort", onOuterAbort);
    try {
      const res = await askModel(req, controller.signal);
      const cost = actualCost(res.model, { input_tokens: res.inputTokens, output_tokens: res.outputTokens }, 0);
      await ctx.usage.record({ ...zeroUsage(ctx, stage, res.model, res.finish), input_tokens: res.inputTokens, output_tokens: res.outputTokens, cost_usd: cost });
      ctx.log?.(`${stage}: ${res.inputTokens} in / ${res.outputTokens} out tokens, $${cost.toFixed(4)} (${res.finish})`);
      return res;
    } catch (e) {
      if (controller.signal.aborted && !(e instanceof ProviderError)) {
        await ctx.usage.record(zeroUsage(ctx, stage, req.model, "timeout"));
        // Cut short by the batch's deadline: the next batch gives it the full time.
        if (timeout < timeoutMs || ctx.signal?.aborted) throw new DeadlineError(`Stopped: ${stage} call timed out`);
        // It had its full time. Try once more if that fits, then give up, or the run would repeat (and pay for) it forever.
        if (!slow && ctx.deadline - Date.now() > timeoutMs + 1_000) {
          slow = true;
          ctx.log?.(`${stage}: no answer in ${Math.round(timeoutMs / 1000)} seconds, trying once more`);
          continue;
        }
        throw new ExtractionError(`The AI model didn't answer within ${Math.round(timeoutMs / 1000)} seconds. AI_TIMEOUT_MS gives it longer.`, "timeout");
      }
      // Honour retry-after on 429 (per-minute token windows can need ~10-60 s).
      const asked = e instanceof ProviderError && e.kind === "rate_limit" ? e.retryAfterMs : null;
      const base = RUNTIME.retryBackoffMs[attempt];
      const backoff = base === undefined ? undefined : asked !== null && asked > base ? Math.min(asked + 250, 65_000) : base;
      if (e instanceof ProviderError && e.retryable && backoff !== undefined && ctx.deadline - Date.now() > backoff + 5_000) {
        const status = e.status ?? "conn";
        ctx.log?.(`${stage}: retry ${attempt + 1} after ${status}`);
        await ctx.usage.record(zeroUsage(ctx, stage, req.model, `retry_${status}`));
        await sleep(backoff);
        continue;
      }
      throw e;
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onOuterAbort);
    }
  }
}

export class ExtractionError extends Error {
  constructor(
    message: string,
    public readonly stopReason: string | null,
  ) {
    super(message);
  }
}
