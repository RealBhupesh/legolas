import type Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { BOUNDS, WEB_FETCH_TOOL, WEB_SEARCH_TOOL } from "../config";
import { callClaude, ExtractionError, textOf, type CallContext } from "./client";
import { toStrictJsonSchema } from "./schemas";

/**
 * Thinking off where the model allows it, so max_tokens bounds visible output. Claude Sonnet
 * 5.5 rejects {type:"disabled"} and takes {type:"between_tools"} instead (effort <= high).
 * Other models keep their default thinking and run at low effort.
 */
function thinkingFor(model: string): Pick<Anthropic.MessageCreateParamsNonStreaming, "thinking"> {
  if (model === "claude-sonnet-5-5") return { thinking: { type: "between_tools" } };
  return {};
}

/** Tool-free call with output_config.format, then zod validation in code. */
export async function extractJson<S extends z.ZodType>(
  ctx: CallContext,
  stage: string,
  args: {
    model: string;
    schema: S;
    system: string;
    user: string;
    maxTokens: number;
    timeoutMs: number;
  },
): Promise<z.infer<S>> {
  const inputEstimate = Math.ceil((args.system.length + args.user.length) / 3) + 1_000;
  const { message } = await callClaude(
    ctx,
    stage,
    {
      model: args.model,
      max_tokens: args.maxTokens,
      ...thinkingFor(args.model),
      system: args.system,
      messages: [{ role: "user", content: args.user }],
      output_config: {
        effort: "low",
        format: { type: "json_schema", schema: toStrictJsonSchema(args.schema) },
      },
    },
    { timeoutMs: args.timeoutMs, budget: { model: args.model, inputTokens: inputEstimate, maxTokens: args.maxTokens, searchMaxUses: 0 } },
  );
  if (message.stop_reason === "refusal") throw new ExtractionError(`${stage}: model declined (refusal)`, "refusal");
  if (message.stop_reason === "max_tokens") throw new ExtractionError(`${stage}: output hit max_tokens`, "max_tokens");
  let json: unknown;
  try {
    json = JSON.parse(textOf(message));
  } catch {
    throw new ExtractionError(`${stage}: response was not valid JSON`, message.stop_reason);
  }
  const parsed = args.schema.safeParse(json);
  if (!parsed.success) throw new ExtractionError(`${stage}: schema validation failed: ${parsed.error.message.slice(0, 300)}`, message.stop_reason);
  return parsed.data;
}

export interface CapturedSearch {
  query: string;
  results: Array<{ url: string; title: string; page_age: string | null }>;
  error: string | null;
}

export interface CapturedFetch {
  url: string;
  content_type: string;
  text: string;
  retrieved_at: string;
  error: string | null;
}

export interface GatherResult {
  finalText: string;
  searches: CapturedSearch[];
  fetches: CapturedFetch[];
  stopReason: string | null;
}

/** Pull search URLs and fetched page text out of the response blocks. */
export function captureBlocks(blocks: Anthropic.ContentBlock[]): { searches: CapturedSearch[]; fetches: CapturedFetch[] } {
  const queries = new Map<string, string>();
  const fetchUrls = new Map<string, string>();
  const searches: CapturedSearch[] = [];
  const fetches: CapturedFetch[] = [];
  for (const b of blocks) {
    if (b.type === "server_tool_use") {
      const input = (b.input ?? {}) as { query?: string; url?: string };
      if (b.name === "web_search") queries.set(b.id, input.query ?? "");
      if (b.name === "web_fetch") fetchUrls.set(b.id, input.url ?? "");
    } else if (b.type === "web_search_tool_result") {
      const query = queries.get(b.tool_use_id) ?? "";
      if (Array.isArray(b.content)) {
        searches.push({
          query,
          results: b.content.map((r) => ({ url: r.url, title: r.title, page_age: r.page_age ?? null })),
          error: null,
        });
      } else {
        searches.push({ query, results: [], error: b.content.error_code });
      }
    } else if (b.type === "web_fetch_tool_result") {
      const requested = fetchUrls.get(b.tool_use_id) ?? "";
      const c = b.content;
      if (c.type === "web_fetch_tool_result_error") {
        fetches.push({ url: requested, content_type: "", text: "", retrieved_at: new Date().toISOString(), error: c.error_code });
        continue;
      }
      const src = c.content.source;
      const isText = src.type === "text";
      fetches.push({
        url: c.url || requested,
        content_type: isText ? src.media_type : src.media_type, // "text/plain" or "application/pdf"
        text: isText ? src.data.slice(0, BOUNDS.pageTextChars) : "",
        retrieved_at: c.retrieved_at ?? new Date().toISOString(),
        error: null,
      });
    }
  }
  return { searches, fetches };
}

/** Gather call: web tools on, tool_choice auto, loop on pause_turn. */
export async function gather(
  ctx: CallContext,
  stage: string,
  args: {
    model: string;
    system: string;
    user: string;
    maxTokens: number;
    timeoutMs: number;
    searchMaxUses: number;
    fetchMaxUses: number;
    inputTokensWorstCase: number;
  },
): Promise<GatherResult> {
  const tools: Anthropic.ToolUnion[] = [];
  if (args.searchMaxUses > 0) tools.push({ type: WEB_SEARCH_TOOL, name: "web_search", max_uses: args.searchMaxUses });
  if (args.fetchMaxUses > 0) {
    tools.push({
      type: WEB_FETCH_TOOL,
      name: "web_fetch",
      max_uses: args.fetchMaxUses,
      max_content_tokens: BOUNDS.maxContentTokens,
      citations: { enabled: false },
    });
  }
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: args.user }];
  const allBlocks: Anthropic.ContentBlock[] = [];
  let stopReason: string | null = null;
  let last: Anthropic.Message | null = null;
  for (let turn = 0; turn <= BOUNDS.maxPauseTurns; turn++) {
    const { message } = await callClaude(
      ctx,
      turn === 0 ? stage : `${stage}:continue`,
      {
        model: args.model,
        max_tokens: args.maxTokens,
        ...thinkingFor(args.model),
        output_config: { effort: "medium" },
        system: args.system,
        tools,
        tool_choice: { type: "auto" },
        messages,
      },
      {
        timeoutMs: args.timeoutMs,
        budget: {
          model: args.model,
          inputTokens: args.inputTokensWorstCase,
          maxTokens: args.maxTokens,
          searchMaxUses: args.searchMaxUses,
        },
      },
    );
    last = message;
    allBlocks.push(...message.content);
    stopReason = message.stop_reason;
    if (message.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: message.content });
  }
  const { searches, fetches } = captureBlocks(allBlocks);
  return { finalText: last ? textOf(last) : "", searches, fetches, stopReason };
}
