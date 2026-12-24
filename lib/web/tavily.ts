import { BOUNDS, TAVILY_CREDIT_USD } from "../config";
import { withBudget, zeroUsage, type CallContext } from "../ai/client";
import { DeadlineError } from "../limits";

/**
 * Tavily search (URL lists the code can store and check) and extract (fallback page text when
 * our own fetch is blocked). Called with fetch; the key stays in a server env var.
 */

export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
  published_date: string | null;
}

export interface CapturedSearch {
  query: string;
  results: SearchResult[];
  error: string | null;
}

function key(): string {
  const k = process.env.TAVILY_API_KEY;
  if (!k) throw new Error("TAVILY_API_KEY is not set");
  return k;
}

async function post(path: string, body: unknown, ctx: CallContext, timeoutMs: number): Promise<Response> {
  const timeout = Math.min(timeoutMs, ctx.deadline - Date.now() - 500);
  if (timeout <= 1_000) throw new DeadlineError();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(`https://api.tavily.com/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key()}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** One basic search = 1 credit. Checked against limits before it is sent, logged after. */
export async function tavilySearch(
  ctx: CallContext,
  stage: string,
  query: string,
  opts: { maxResults: number; country?: string | null },
): Promise<CapturedSearch> {
  return withBudget(ctx, { model: "tavily", inputTokens: 0, maxTokens: 0, searchMaxUses: 1 }, async () => {
    let res: Response;
    try {
      res = await post(
        "search",
        {
          query,
          search_depth: "basic",
          max_results: Math.min(20, opts.maxResults),
          topic: "general",
          include_answer: false,
          include_raw_content: false,
          include_published_date: true,
          include_usage: true,
          ...(opts.country ? { country: opts.country } : {}),
        },
        ctx,
        20_000,
      );
    } catch (e) {
      if (e instanceof DeadlineError) throw e;
      await ctx.usage.record(zeroUsage(ctx, stage, "tavily", "error"));
      return { query, results: [], error: (e as Error).name === "AbortError" ? "timeout" : (e as Error).message.slice(0, 120) };
    }
    if (!res.ok) {
      await ctx.usage.record(zeroUsage(ctx, stage, "tavily", `http_${res.status}`));
      return { query, results: [], error: `http_${res.status}` };
    }
    const data = (await res.json()) as {
      results?: Array<{ url: string; title?: string; content?: string; published_date?: string | null }>;
      usage?: { credits?: number };
    };
    const credits = data.usage?.credits ?? 1;
    await ctx.usage.record({
      ...zeroUsage(ctx, stage, "tavily", "ok"),
      web_search_requests: 1,
      cost_usd: credits * TAVILY_CREDIT_USD,
      search_cost_usd: credits * TAVILY_CREDIT_USD,
    });
    ctx.log?.(`${stage}: tavily "${query}" -> ${data.results?.length ?? 0} results (${credits} credit)`);
    return {
      query,
      results: (data.results ?? []).map((r) => ({
        url: r.url,
        title: r.title ?? "",
        snippet: (r.content ?? "").slice(0, 400),
        published_date: r.published_date ?? null,
      })),
      error: null,
    };
  });
}

/** Fallback page text for URLs our own fetch could not read. 1 credit per 5 successes. */
export async function tavilyExtract(
  ctx: CallContext,
  stage: string,
  urls: string[],
): Promise<Array<{ url: string; text: string | null; error: string | null }>> {
  if (!urls.length) return [];
  return withBudget(ctx, { model: "tavily", inputTokens: 0, maxTokens: 0, searchMaxUses: Math.ceil(urls.length / 5) }, async () => {
    let res: Response;
    try {
      res = await post("extract", { urls: urls.slice(0, 20), extract_depth: "basic", format: "text", include_usage: true }, ctx, 30_000);
    } catch (e) {
      if (e instanceof DeadlineError) throw e;
      return urls.map((url) => ({ url, text: null, error: "extract_failed" }));
    }
    if (!res.ok) return urls.map((url) => ({ url, text: null, error: `extract_http_${res.status}` }));
    const data = (await res.json()) as {
      results?: Array<{ url: string; raw_content?: string }>;
      failed_results?: Array<{ url: string; error?: string }>;
      usage?: { credits?: number };
    };
    const ok = data.results ?? [];
    const credits = data.usage?.credits ?? Math.ceil(ok.length / 5);
    await ctx.usage.record({
      ...zeroUsage(ctx, stage, "tavily", "ok"),
      web_fetch_requests: ok.length,
      cost_usd: credits * TAVILY_CREDIT_USD,
      search_cost_usd: credits * TAVILY_CREDIT_USD,
    });
    return urls.map((url) => {
      const hit = ok.find((r) => r.url === url) ?? ok.find((r) => r.url.replace(/\/$/, "") === url.replace(/\/$/, ""));
      if (hit?.raw_content) return { url, text: hit.raw_content.slice(0, BOUNDS.pageTextChars), error: null };
      const fail = data.failed_results?.find((r) => r.url === url);
      return { url, text: null, error: fail?.error ?? "not_extracted" };
    });
  });
}
