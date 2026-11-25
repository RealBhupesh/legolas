import { z } from "zod";
import { FACT_FIELDS, METRICS, OWNERSHIP_PREFS, OWNERSHIP_TYPES, PERIOD_TYPES, SOURCE_TYPES } from "../types";

/**
 * Schemas for the tool-free extract calls. Strict structured outputs have limits on optional
 * and union parameters, so every field is required and "unknown" is an explicit value
 * (empty string or an enum member) instead of null.
 */

export const OwnershipPrefsSchema = z.object(
  Object.fromEntries(OWNERSHIP_TYPES.map((t) => [t, z.enum(OWNERSHIP_PREFS)])) as Record<
    (typeof OWNERSHIP_TYPES)[number],
    z.ZodEnum<{ [K in (typeof OWNERSHIP_PREFS)[number]]: K }>
  >,
);

export const ThesisSchema = z.object({
  industry_key: z.string().describe("Short lowercase key for the industry, e.g. 'hvac', 'commercial_landscaping'"),
  industry_keywords: z.array(z.string()),
  synonyms: z.array(z.string()),
  adjacent_keywords: z.array(z.string()).describe("Related but not core industries; only if the user implies them"),
  geography_description: z.string(),
  geography_country: z.string().describe("ISO-2 code, '' if not stated"),
  geography_states: z.array(z.string()).describe("US state codes covered; [] for the whole country or unknown"),
  geography_required: z.boolean(),
  size_metric: z.enum(METRICS),
  size_specified: z.boolean(),
  size_min: z.number().describe("Base units, e.g. 2000000; 0 if none"),
  size_max: z.number().describe("Base units; 0 if no upper bound"),
  currency: z.string().describe("ISO code, 'USD' if '$' and US context"),
  size_required: z.boolean(),
  ownership: OwnershipPrefsSchema,
});
export type ThesisExtraction = z.infer<typeof ThesisSchema>;

export const QueriesSchema = z.object({
  queries: z.array(z.string()).describe("2 to 4 web search queries, each under 12 words"),
});

export const CandidatesSchema = z.object({
  candidates: z.array(
    z.object({
      name: z.string(),
      website_url: z.string().describe("Company's own website URL, '' if unknown"),
      city: z.string(),
      state: z.string(),
      reason: z.string(),
      lead_url: z.string().describe("URL where the company was found, '' if none"),
    }),
  ),
});
export type CandidatesExtraction = z.infer<typeof CandidatesSchema>;

export const FactsSchema = z.object({
  entity_name: z.string().describe("The company's name as its own site writes it"),
  aliases: z.array(z.string()),
  hq_city: z.string(),
  hq_state: z.string(),
  facts: z.array(
    z.object({
      field: z.enum(FACT_FIELDS),
      value: z.string(),
      ownership_type: z.enum([...OWNERSHIP_TYPES, "not_applicable"]),
      page_id: z.string(),
      quote: z.string().describe("Verbatim text copied from the page, 5 to 40 words"),
    }),
  ),
  financial_facts: z.array(
    z.object({
      entity_name_in_source: z.string(),
      metric: z.enum(METRICS),
      adjusted: z.boolean(),
      value_low: z.number(),
      value_high: z.number(),
      original_text: z.string(),
      period_type: z.enum(PERIOD_TYPES),
      fiscal_year: z.string().describe("4-digit year only if the quote or its sentence states it, else ''"),
      as_of_date: z.string().describe("YYYY-MM-DD only if stated, else ''"),
      source_type_suggestion: z.enum(SOURCE_TYPES),
      page_id: z.string(),
      quote: z.string().describe("Verbatim text copied from the page that contains the figure"),
    }),
  ),
});
export type FactsExtraction = z.infer<typeof FactsSchema>;

/** JSON Schema for output_config.format, with additionalProperties:false everywhere. */
export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === "$schema") continue;
        o[k] = walk(v);
      }
      if (o.type === "object") {
        o.additionalProperties = false;
        if (o.properties && typeof o.properties === "object") o.required = Object.keys(o.properties as object);
      }
      return o;
    }
    return node;
  };
  return walk(js) as Record<string, unknown>;
}
