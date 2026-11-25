import Anthropic from "@anthropic-ai/sdk";
import { RUNTIME, SEARCH_PRICE_USD } from "../config";
import { actualCost, checkCall, DeadlineError, LimitError, type CallBudget, type SpendSoFar } from "../limits";

/** Where usage rows go and where spend-so-far comes from. The DB implements it; tests can stub it. */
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
  web_search_requests: number;
  web_fetch_requests: number;
  cost_usd: number;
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

let client: Anthropic | null = null;
function getClient(): Anthropic {
  // Retries are handled below so they can respect the request deadline and be logged.
  if (!client) client = new Anthropic({ maxRetries: 0 });
  return client;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function retryable(e: unknown): boolean {
  if (e instanceof Anthropic.RateLimitError) return true; // 429
  if (e instanceof Anthropic.InternalServerError) return true; // 5xx incl. 529 overloaded
  if (e instanceof Anthropic.APIConnectionTimeoutError) return false; // our own timeout: don't retry blindly
  if (e instanceof Anthropic.APIConnectionError) return true;
  if (e instanceof Anthropic.APIError && typeof e.status === "number" && e.status >= 500) return true;
  return false;
}

export interface CallResult {
  message: Anthropic.Message;
  costUsd: number;
}

/**
 * Every Claude call goes through here:
 *  1. refuse up front if the call's worst case would cross a run or daily cap;
 *  2. apply min(per-call timeout, remaining request deadline) via AbortController;
 *  3. retry 429 / 529 / 5xx at most twice (2 s, then 6 s) if the deadline allows;
 *  4. write an api_usage row for every attempt that returned usage.
 */
export async function callClaude(
  ctx: CallContext,
  stage: string,
  params: Anthropic.MessageCreateParamsNonStreaming,
  opts: { timeoutMs: number; budget: CallBudget },
): Promise<CallResult> {
  for (let attempt = 0; ; attempt++) {
    const spent = await ctx.usage.spent(ctx.runId);
    const check = checkCall(spent, opts.budget, ctx.runId !== null);
    if (!check.ok) throw new LimitError(check.reason!, check.scope!);

    const remaining = ctx.deadline - Date.now();
    if (remaining <= 1_000) throw new DeadlineError();
    const timeout = Math.min(opts.timeoutMs, remaining - 500);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const onOuterAbort = () => controller.abort();
    ctx.signal?.addEventListener("abort", onOuterAbort);
    try {
      const message = await getClient().messages.create(params, { signal: controller.signal, timeout });
      const searches = message.usage.server_tool_use?.web_search_requests ?? 0;
      const fetches = message.usage.server_tool_use?.web_fetch_requests ?? 0;
      const cost = actualCost(message.model, message.usage, searches);
      await ctx.usage.record({
        run_id: ctx.runId,
        stage,
        model: message.model,
        input_tokens: message.usage.input_tokens,
        output_tokens: message.usage.output_tokens,
        cache_tokens: (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
        web_search_requests: searches,
        web_fetch_requests: fetches,
        cost_usd: cost,
        search_cost_usd: searches * SEARCH_PRICE_USD,
        outcome: message.stop_reason ?? "unknown",
      });
      ctx.log?.(
        `${stage}: ${message.usage.input_tokens} in / ${message.usage.output_tokens} out, ${searches} searches, ${fetches} fetches, $${cost.toFixed(4)} (${message.stop_reason})`,
      );
      return { message, costUsd: cost };
    } catch (e) {
      if (controller.signal.aborted && !(e instanceof Anthropic.APIError && e.status)) {
        // Timed out or cancelled: no usage is returned to us, so record a zero-token marker row.
        await ctx.usage.record({
          run_id: ctx.runId,
          stage,
          model: String(params.model),
          input_tokens: 0,
          output_tokens: 0,
          cache_tokens: 0,
          web_search_requests: 0,
          web_fetch_requests: 0,
          cost_usd: 0,
          search_cost_usd: 0,
          outcome: "timeout",
        });
        throw new DeadlineError(`Stopped: ${stage} call timed out`);
      }
      const backoff = RUNTIME.retryBackoffMs[attempt];
      if (retryable(e) && backoff !== undefined && ctx.deadline - Date.now() > backoff + 5_000) {
        ctx.log?.(`${stage}: retry ${attempt + 1} after ${e instanceof Anthropic.APIError ? e.status : "connection error"}`);
        await ctx.usage.record({
          run_id: ctx.runId,
          stage,
          model: String(params.model),
          input_tokens: 0,
          output_tokens: 0,
          cache_tokens: 0,
          web_search_requests: 0,
          web_fetch_requests: 0,
          cost_usd: 0,
          search_cost_usd: 0,
          outcome: `retry_${e instanceof Anthropic.APIError ? e.status : "conn"}`,
        });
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

/** Text of the final assistant turn. */
export function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}
