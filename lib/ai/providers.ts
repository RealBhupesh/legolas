import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import { aiProvider, aiSetupProblem, type AiProvider } from "../config";

/** One question with a strict JSON answer. The same for every service. */
export interface ModelRequest {
  model: string;
  system: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
  /** Includes the model's reasoning, which is billed as output. */
  maxTokens: number;
  reasoning: "low" | "medium" | "high";
}

export interface ModelAnswer {
  model: string;
  text: string;
  /** "schema": the service gave up on matching the schema, so the text must not be used. */
  finish: "stop" | "length" | "refusal" | "schema" | "other";
  inputTokens: number;
  outputTokens: number;
}

type ErrorKind = "rate_limit" | "server" | "connection" | "schema" | "too_large" | "other";

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: ErrorKind,
    readonly status: number | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
  get retryable() {
    return this.kind === "rate_limit" || this.kind === "server" || this.kind === "connection";
  }
}

export function askModel(req: ModelRequest, signal: AbortSignal): Promise<ModelAnswer> {
  const problem = aiSetupProblem();
  if (problem) return Promise.reject(new ProviderError(problem, "other"));
  const p = aiProvider();
  return p === "anthropic" ? askAnthropic(req, signal) : askChat(p, req, signal);
}

const seconds = (v: string | null | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) * 1000 : null);
const kindOf = (status: number): ErrorKind => (status === 429 ? "rate_limit" : status >= 500 ? "server" : status === 413 ? "too_large" : "other");

/** fetch gives up when no reply starts within 5 minutes, and a model on a slow machine can need longer. */
function patientPost(url: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith("https:") ? httpsRequest : httpRequest)(url, { method: "POST", headers, signal }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("error", reject);
      res.on("end", () => resolve(new Response(Buffer.concat(parts), { status: res.statusCode, headers: res.headers["retry-after"] ? { "retry-after": res.headers["retry-after"] } : {} })));
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** Groq, OpenAI and local servers share one wire format, with small differences. */
async function askChat(provider: Exclude<AiProvider, "anthropic">, req: ModelRequest, signal: AbortSignal): Promise<ModelAnswer> {
  const base = provider === "groq" ? "https://api.groq.com/openai/v1" : provider === "openai" ? process.env.AI_BASE_URL || "https://api.openai.com/v1" : process.env.AI_BASE_URL!;
  const key = provider === "groq" ? process.env.GROQ_API_KEY : provider === "openai" ? process.env.OPENAI_API_KEY : process.env.AI_API_KEY;
  const reasons = provider !== "local" && process.env.AI_REASONING !== "off";
  const body = {
    model: req.model,
    messages: [
      { role: "system", content: req.system },
      { role: "user", content: req.user },
    ],
    response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: req.schema } },
    ...(provider === "local" ? { max_tokens: req.maxTokens } : { max_completion_tokens: req.maxTokens }),
    ...(reasons ? { reasoning_effort: req.reasoning } : {}),
    ...(provider === "groq" && reasons ? { include_reasoning: false } : {}),
  };
  let res: Response;
  let raw: string;
  try {
    const url = `${base.replace(/\/+$/, "")}/chat/completions`;
    const headers = { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
    res = provider === "local" ? await patientPost(url, headers, JSON.stringify(body), signal) : await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
    raw = await res.text();
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ProviderError(`Can't reach the AI model: ${((e as Error).cause as Error | undefined)?.message ?? (e as Error).message}`, "connection");
  }
  let data: {
    model?: string;
    error?: { message?: string; code?: string } | string;
    choices?: Array<{ finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  } = {};
  try {
    data = JSON.parse(raw);
  } catch {
    if (res.ok) throw new ProviderError("The AI model's server sent something other than JSON", "server", res.status);
  }
  if (!res.ok) {
    const err = typeof data.error === "string" ? { message: data.error } : data.error;
    // Groq answers 400 when the generated JSON fails the strict schema.
    const schema = err?.code === "json_validate_failed";
    throw new ProviderError(`${res.status} ${(err?.message ?? raw).slice(0, 300)}`, schema ? "schema" : kindOf(res.status), res.status, seconds(res.headers.get("retry-after")));
  }
  const choice = data.choices?.[0];
  const finish = choice?.message?.refusal || choice?.finish_reason === "content_filter" ? "refusal" : choice?.finish_reason === "stop" ? "stop" : choice?.finish_reason === "length" ? "length" : "other";
  return {
    model: data.model || req.model,
    text: bareJson(choice?.message?.content ?? ""),
    finish,
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
}

/** Some local models put their thinking or a code fence around the answer. */
function bareJson(text: string): string {
  const s = text.replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim();
  return /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(s)?.[1] ?? s;
}

let anthropic: Anthropic | null = null;

async function askAnthropic(req: ModelRequest, signal: AbortSignal): Promise<ModelAnswer> {
  // Retries happen in client.ts, where they respect the deadline and are recorded.
  anthropic ??= new Anthropic({ maxRetries: 0 });
  const { type, schema } = jsonSchemaOutputFormat(req.schema as { type: "object" });
  try {
    const r = await anthropic.messages.create(
      {
        model: req.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
        output_config: { format: { type, schema }, ...(process.env.AI_REASONING === "off" ? {} : { effort: req.reasoning }) },
      },
      { signal },
    );
    const finish = ({ end_turn: "stop", max_tokens: "length", model_context_window_exceeded: "length", refusal: "refusal", schema_enforcement_failed: "schema" } as const)[r.stop_reason as string] ?? "other";
    return {
      model: r.model,
      text: r.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
      finish,
      inputTokens: r.usage.input_tokens + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0),
      outputTokens: r.usage.output_tokens,
    };
  } catch (e) {
    if (signal.aborted) throw e;
    if (e instanceof Anthropic.APIConnectionError) throw new ProviderError(`Can't reach the AI model: ${e.message}`, "connection");
    if (e instanceof Anthropic.APIError) throw new ProviderError(e.message.slice(0, 300), kindOf(e.status ?? 0), e.status ?? null, seconds(e.headers?.get("retry-after")));
    throw e;
  }
}
