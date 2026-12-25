import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CallContext, UsageRow } from "@/lib/ai/client";

/** A real local HTTP server stands in for each service, so the wire format is checked, not mocked. */
let server: Server;
let base: string;
let seen: Array<{ path: string; headers: IncomingMessage["headers"]; body: Record<string, any> }>;
let replies: Array<{ status?: number; headers?: Record<string, string>; body: unknown }>;

beforeEach(async () => {
  [seen, replies] = [[], []];
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      seen.push({ path: req.url!, headers: req.headers, body: JSON.parse(raw) });
      const r = replies.shift() ?? { status: 500, body: {} };
      res.writeHead(r.status ?? 200, { "content-type": "application/json", ...r.headers }).end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  vi.resetModules();
  for (const k of ["GROQ_API_KEY", "AI_PRICE", "AI_LIGHT_PRICE", "AI_LIGHT_MODEL", "AI_REASONING"]) vi.stubEnv(k, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

const Schema = z.object({ name: z.string(), revenue: z.number().nullable() });
const ANSWER = JSON.stringify({ name: "Acme", revenue: 12.4 });

async function ask() {
  const rows: UsageRow[] = [];
  const ctx: CallContext = { runId: null, deadline: Date.now() + 60_000, usage: { spent: async () => ({ runSpendUsd: 0, runSearches: 0, daySpendUsd: 0, daySearches: 0 }), record: async (r) => void rows.push(r) } };
  const { extractJson } = await import("@/lib/ai/calls");
  const { LIGHT_MODEL } = await import("@/lib/config");
  const out = await extractJson(ctx, "t", { model: LIGHT_MODEL, schema: Schema, schemaName: "facts", system: "S", user: "U", maxTokens: 500, timeoutMs: 20_000 }).catch((e: Error) => e);
  return { out, rows };
}
const chat = (content: string, finish = "stop") => ({ body: { model: "m-1", choices: [{ finish_reason: finish, message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } } });
const claude = (text: string, stop = "end_turn") => ({ body: { id: "x", type: "message", role: "assistant", model: "big-1-dated", content: [{ type: "text", text }], stop_reason: stop, usage: { input_tokens: 1000, output_tokens: 200 } } });

describe("model providers", () => {
  it("speaks to a local server without a key, unwraps its thinking, and charges nothing", async () => {
    vi.stubEnv("AI_PROVIDER", "local");
    vi.stubEnv("AI_BASE_URL", `${base}/v1/`);
    vi.stubEnv("AI_MODEL", "m-1");
    replies = [chat(`<think>hmm</think>\n\`\`\`json\n${ANSWER}\n\`\`\``)];
    const { out, rows } = await ask();
    expect(out).toEqual({ name: "Acme", revenue: 12.4 });
    expect(seen[0].path).toBe("/v1/chat/completions");
    expect(seen[0].headers.authorization).toBeUndefined();
    expect(seen[0].body).toMatchObject({ model: "m-1", max_tokens: 500, response_format: { json_schema: { strict: true } } });
    expect(seen[0].body).not.toHaveProperty("reasoning_effort");
    expect(rows).toMatchObject([{ input_tokens: 1000, output_tokens: 200, cost_usd: 0, outcome: "stop" }]);
  });

  it("speaks to OpenAI, waits out a rate limit, and prices the call from AI_PRICE", async () => {
    vi.stubEnv("AI_PROVIDER", "openai");
    vi.stubEnv("AI_BASE_URL", base);
    vi.stubEnv("OPENAI_API_KEY", "k-test");
    vi.stubEnv("AI_MODEL", "m-1");
    vi.stubEnv("AI_PRICE", "2/10");
    replies = [{ status: 429, headers: { "retry-after": "0" }, body: { error: { message: "slow down" } } }, chat(ANSWER)];
    const { out, rows } = await ask();
    expect(out).toMatchObject({ name: "Acme" });
    expect(seen[1].headers.authorization).toBe("Bearer k-test");
    expect(seen[1].body).toMatchObject({ max_completion_tokens: 500, reasoning_effort: "low" });
    expect(rows.map((r) => r.outcome)).toEqual(["retry_429", "stop"]);
    expect(rows[1].cost_usd).toBeCloseTo(0.004);
  }, 15_000);

  it("speaks to Anthropic, moves up to the main model when the schema fails, and prices each model", async () => {
    vi.stubEnv("AI_PROVIDER", "anthropic");
    vi.stubEnv("ANTHROPIC_BASE_URL", base);
    vi.stubEnv("ANTHROPIC_API_KEY", "k-test");
    vi.stubEnv("AI_MODEL", "big-1");
    vi.stubEnv("AI_LIGHT_MODEL", "small-1");
    vi.stubEnv("AI_PRICE", "4/20");
    replies = [claude("{", "schema_enforcement_failed"), claude(ANSWER)];
    const { out, rows } = await ask();
    expect(out).toMatchObject({ revenue: 12.4 });
    expect(seen.map((s) => s.body.model)).toEqual(["small-1", "big-1"]);
    expect(seen[0].path).toBe("/v1/messages");
    expect(seen[0].body).toMatchObject({ max_tokens: 500, system: "S", output_config: { effort: "low", format: { type: "json_schema", schema: { additionalProperties: false } } } });
    expect(rows[1]).toMatchObject({ model: "big-1-dated", cost_usd: 0.008 });
  });

  it("reports a refusal, a cut-off answer and a rejected request as failed extractions, without retrying", async () => {
    vi.stubEnv("AI_PROVIDER", "anthropic");
    vi.stubEnv("ANTHROPIC_BASE_URL", base);
    vi.stubEnv("ANTHROPIC_API_KEY", "k-test");
    vi.stubEnv("AI_MODEL", "big-1");
    for (const [reply, message] of [[claude("", "refusal"), /declined/], [claude('{"na', "max_tokens"), /cut off/], [{ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "no such field" } } }, /no such field/]] as const) {
      replies = [reply as never];
      seen = [];
      expect(((await ask()).out as Error).message).toMatch(message);
      expect(seen).toHaveLength(1);
    }
  });

  it("says what is missing, and prices an unknown paid model high", async () => {
    vi.stubEnv("AI_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("AI_MODEL", "");
    const c = await import("@/lib/config");
    expect(c.aiSetupProblem()).toContain("OPENAI_API_KEY and AI_MODEL");
    expect(c.priceFor("anything").output).toBeGreaterThanOrEqual(50);
    vi.stubEnv("AI_PROVIDER", "grok");
    expect(c.aiSetupProblem()).toContain("must be");
  });
});

describe("a model that never answers", () => {
  const call = async (deadlineMs: number) => {
    let asked = 0;
    const slow = createServer(() => void asked++);
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    vi.stubEnv("AI_PROVIDER", "local");
    vi.stubEnv("AI_MODEL", "m");
    vi.stubEnv("AI_BASE_URL", `http://127.0.0.1:${(slow.address() as { port: number }).port}/v1`);
    const { callModel } = await import("@/lib/ai/client");
    const ctx: CallContext = { runId: null, deadline: Date.now() + deadlineMs, usage: { spent: async () => ({ runSpendUsd: 0, runSearches: 0, daySpendUsd: 0, daySearches: 0 }), record: async () => {} } };
    const req = { model: "m", system: "s", user: "u", schema: {}, schemaName: "x", maxTokens: 10, reasoning: "low" as const };
    const error = await callModel(ctx, "test", req, { timeoutMs: 1_000, budget: { model: "m", inputTokens: 2, maxTokens: 10, searchMaxUses: 0 } }).catch((e: Error) => e);
    slow.closeAllConnections();
    slow.close();
    return { asked, error: error as Error };
  };
  it("is asked twice at most, then fails for good, so a run can't repeat it forever", async () => {
    const r = await call(10_000);
    expect(r.asked).toBe(2);
    expect(r.error.constructor.name).toBe("ExtractionError");
    expect(r.error.message).toMatch(/didn't answer within 1 seconds/);
  });
  it("can be tried again later when the batch's deadline cut it short", async () => {
    const r = await call(1_400);
    expect(r.asked).toBe(1);
    expect(r.error.constructor.name).toBe("DeadlineError");
  });
});
