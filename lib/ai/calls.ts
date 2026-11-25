import Groq from "groq-sdk";
import type { z } from "zod";
import { callModel, ExtractionError, type CallContext } from "./client";
import { toStrictJsonSchema } from "./schemas";

/**
 * Tool-free call with strict JSON-schema structured output, then zod validation in code.
 * gpt-oss reasoning tokens count against max_completion_tokens and are billed as output;
 * reasoning text is not returned (include_reasoning: false).
 */
export async function extractJson<S extends z.ZodType>(
  ctx: CallContext,
  stage: string,
  args: {
    model: string;
    schema: S;
    schemaName: string;
    system: string;
    user: string;
    maxTokens: number;
    timeoutMs: number;
    reasoning?: "low" | "medium" | "high";
  },
): Promise<z.infer<S>> {
  const inputEstimate = Math.ceil((args.system.length + args.user.length) / 3) + 1_000;
  let res;
  try {
    res = await callModel(
      ctx,
      stage,
      {
        model: args.model,
        max_completion_tokens: args.maxTokens,
        reasoning_effort: args.reasoning ?? "low",
        include_reasoning: false,
        messages: [
          { role: "system", content: args.system },
          { role: "user", content: args.user },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: args.schemaName, strict: true, schema: toStrictJsonSchema(args.schema) },
        },
      },
      { timeoutMs: args.timeoutMs, budget: { model: args.model, inputTokens: inputEstimate, maxTokens: args.maxTokens, searchMaxUses: 0 } },
    );
  } catch (e) {
    // Groq returns 400 when generated JSON fails the schema; that is a failed extraction.
    if (e instanceof Groq.BadRequestError) throw new ExtractionError(`${stage}: ${e.message.slice(0, 300)}`, "schema");
    if (e instanceof Groq.APIError && e.status === 413) {
      throw new ExtractionError(
        `${stage}: prompt is larger than the Groq key's tokens-per-minute limit. Set GROQ_TPM_LIMIT to your tier's limit (free tier: 8000).`,
        "too_large",
      );
    }
    throw e;
  }
  const choice = res.choices[0];
  if (!choice) throw new ExtractionError(`${stage}: empty response`, null);
  if (choice.finish_reason === "length") throw new ExtractionError(`${stage}: output hit max_completion_tokens`, "length");
  const msg = choice.message as { content: string | null; refusal?: string | null };
  if (msg.refusal) throw new ExtractionError(`${stage}: model declined (refusal)`, "refusal");
  let json: unknown;
  try {
    json = JSON.parse(msg.content ?? "");
  } catch {
    throw new ExtractionError(`${stage}: response was not valid JSON`, choice.finish_reason);
  }
  const parsed = args.schema.safeParse(json);
  if (!parsed.success) throw new ExtractionError(`${stage}: schema validation failed: ${parsed.error.message.slice(0, 300)}`, choice.finish_reason);
  return parsed.data;
}
