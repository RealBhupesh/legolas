import { z } from "zod";
import { METRICS, OWNERSHIP_PREFS, OWNERSHIP_TYPES, type Criteria } from "./types";

const str = z.string().max(200);

export const CriteriaSchema = z.object({
  industry_key: str,
  industry_keywords: z.array(str).max(30),
  synonyms: z.array(str).max(30),
  adjacent_keywords: z.array(str).max(30),
  geography: z.object({ description: str, country: z.string().max(2), states: z.array(z.string().length(2)).max(60) }),
  geography_required: z.boolean(),
  size_metric: z.enum(METRICS),
  size_min: z.number().nonnegative().nullable(),
  size_max: z.number().positive().nullable(),
  currency: z.string().min(3).max(3),
  size_required: z.boolean(),
  ownership: z.object(
    Object.fromEntries(OWNERSHIP_TYPES.map((t) => [t, z.enum(OWNERSHIP_PREFS)])) as Record<
      (typeof OWNERSHIP_TYPES)[number],
      z.ZodEnum<{ [K in (typeof OWNERSHIP_PREFS)[number]]: K }>
    >,
  ),
}) satisfies z.ZodType<Criteria>;

export const ThesisInput = z.object({ thesis: z.string().trim().min(5).max(500) });
export const RunInput = z.object({
  thesis: z.string().trim().min(5).max(500),
  criteria: CriteriaSchema,
  /** Market page query string: start from those companies instead of a web search. */
  market: z.string().max(600).optional(),
  /** An imported list: start from its companies instead of a web search. */
  list: z.string().max(64).optional(),
});
