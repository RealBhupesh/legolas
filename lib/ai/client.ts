import Groq from "groq-sdk";
import type { ChatCompletion as GroqChatCompletion, ChatCompletionCreateParamsNonStreaming } from "groq-sdk/resources/chat/completions";
import { RUNTIME } from "../config";
import { actualCost, checkCall, DeadlineError, LimitError, worstCaseCost, type CallBudget, type SpendSoFar } from "../limits";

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

let client: Groq | null = null;
function getClient(): Groq {
  // Retries are handled below so they can respect the request deadline and be logged.
  if (!client) client = new Groq({ maxRetries: 0 });
  return client;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function retryable(e: unknown): boolean {
  if (e instanceof Groq.RateLimitError) return true; // 429
  if (e instanceof Groq.InternalServerError) return true; // 5xx incl. 503 over capacity
  if (e instanceof Groq.APIConnectionTimeoutError) return false; // our own timeout
  if (e instanceof Groq.APIConnectionError) return true;
  return false;
}

export type ChatParams = ChatCompletionCreateParamsNonStreaming;
export type ChatCompletion = GroqChatCompletion;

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
  params: ChatParams,
  opts: { timeoutMs: number; budget: CallBudget },
): Promise<ChatCompletion> {
  return withBudget(ctx, opts.budget, () => attemptModel(ctx, stage, params, opts.timeoutMs));
}

async function attemptModel(ctx: CallContext, stage: string, params: ChatParams, timeoutMs: number): Promise<ChatCompletion> {
  for (let attempt = 0; ; attempt++) {
    const remaining = ctx.deadline - Date.now();
    const timeout = Math.min(timeoutMs, remaining - 500);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const onOuterAbort = () => controller.abort();
    ctx.signal?.addEventListener("abort", onOuterAbort);
    try {
      const res = await getClient().chat.completions.create(params, { signal: controller.signal, timeout });
      const u = res.usage;
      const input = u?.prompt_tokens ?? 0;
      const output = u?.completion_tokens ?? 0;
      const cost = actualCost(res.model || String(params.model), { input_tokens: input, output_tokens: output }, 0);
      await ctx.usage.record({
        ...zeroUsage(ctx, stage, res.model || String(params.model), res.choices[0]?.finish_reason ?? "unknown"),
        input_tokens: input,
        output_tokens: output,
        cost_usd: cost,
      });
      ctx.log?.(`${stage}: ${input} in / ${output} out tokens, $${cost.toFixed(4)} (${res.choices[0]?.finish_reason})`);
      return res;
    } catch (e) {
      if (controller.signal.aborted && !(e instanceof Groq.APIError && e.status)) {
        await ctx.usage.record(zeroUsage(ctx, stage, String(params.model), "timeout"));
        throw new DeadlineError(`Stopped: ${stage} call timed out`);
      }
      // Honour Groq's retry-after on 429 (per-minute token windows can need ~10-60 s).
      const retryAfter = e instanceof Groq.RateLimitError ? Number(e.headers?.get("retry-after")) * 1000 : NaN;
      const base = RUNTIME.retryBackoffMs[attempt];
      const backoff = base === undefined ? undefined : Number.isFinite(retryAfter) && retryAfter > base ? Math.min(retryAfter + 250, 65_000) : base;
      if (retryable(e) && backoff !== undefined && ctx.deadline - Date.now() > backoff + 5_000) {
        const status = e instanceof Groq.APIError ? e.status : "conn";
        ctx.log?.(`${stage}: retry ${attempt + 1} after ${status}`);
        await ctx.usage.record(zeroUsage(ctx, stage, String(params.model), `retry_${status}`));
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
