import type { z } from "zod";
import { MODEL } from "../config";
import { callModel, ExtractionError, type CallContext } from "./client";
import { ProviderError } from "./providers";
import { toStrictJsonSchema } from "./schemas";

/**
 * Tool-free call with strict JSON-schema structured output, then zod validation in code.
 * Reasoning tokens count against maxTokens and are billed as output; reasoning text is not used.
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
  try {
    return await extractOnce(ctx, stage, args);
  } catch (e) {
    // A service can give up on matching the strict schema. That is intermittent, so retry once,
    // moving a light-model call up to the main model.
    if (e instanceof ExtractionError && e.stopReason === "schema_failed") {
      const model = args.model === MODEL ? args.model : MODEL;
      ctx.log?.(`${stage}: output failed the schema; retrying once on ${model}`);
      return extractOnce(ctx, `${stage}:retry`, { ...args, model });
    }
    throw e;
  }
}

async function extractOnce<S extends z.ZodType>(
  ctx: CallContext,
  stage: string,
  args: Parameters<typeof extractJson<S>>[2],
): Promise<z.infer<S>> {
  const inputEstimate = Math.ceil((args.system.length + args.user.length) / 3) + 1_000;
  let res;
  try {
    res = await callModel(
      ctx,
      stage,
      {
        model: args.model,
        maxTokens: args.maxTokens,
        reasoning: args.reasoning ?? "low",
        system: args.system,
        user: args.user,
        schemaName: args.schemaName,
        schema: toStrictJsonSchema(args.schema),
      },
      { timeoutMs: args.timeoutMs, budget: { model: args.model, inputTokens: inputEstimate, maxTokens: args.maxTokens, searchMaxUses: 0 } },
    );
  } catch (e) {
    if (e instanceof ProviderError && e.kind === "schema") throw new ExtractionError(`${stage}: ${e.message}`, "schema_failed");
    if (e instanceof ProviderError && e.kind === "too_large") {
      throw new ExtractionError(`${stage}: prompt is larger than the key's tokens-per-minute limit. Set AI_TPM_LIMIT to your tier's limit (Groq's free tier: 8000).`, "too_large");
    }
    if (e instanceof ProviderError && e.status === 400) throw new ExtractionError(`${stage}: ${e.message}`, "bad_request");
    throw e;
  }
  if (res.finish === "length") throw new ExtractionError(`${stage}: the answer was cut off at its length limit`, "length");
  if (res.finish === "refusal") throw new ExtractionError(`${stage}: model declined (refusal)`, "refusal");
  if (res.finish === "schema") throw new ExtractionError(`${stage}: output failed the schema`, "schema_failed");
  let json: unknown;
  try {
    json = JSON.parse(res.text);
  } catch {
    throw new ExtractionError(`${stage}: response was not valid JSON`, res.finish);
  }
  const parsed = args.schema.safeParse(json);
  if (!parsed.success) throw new ExtractionError(`${stage}: schema validation failed: ${parsed.error.message.slice(0, 300)}`, res.finish);
  return parsed.data;
}
