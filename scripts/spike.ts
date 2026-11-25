/**
 * Compatibility spike. Proves that Tavily search, our own page fetch, and strict structured
 * extraction on Groq's gpt-oss models work together with these keys, before anything else
 * depends on them.
 *
 *   npm run spike -- https://www.example-company.com "Example Company"
 *
 * Writes spike-output.json. Makes 1-2 Tavily calls and 1-2 Groq calls (a few cents at most).
 */
import { writeFileSync } from "node:fs";
import Groq from "groq-sdk";
import type { UsageRow, UsageStore } from "../lib/ai/client";
import { extractFacts, gatherCompany, sanitizePageText } from "../lib/ai/stages";
import { FactsSchema, toStrictJsonSchema } from "../lib/ai/schemas";
import { LIGHT_MODEL, MODEL } from "../lib/config";
import { identityDomain, registrableDomain } from "../lib/domains";
import { evaluateExtraction } from "../lib/evaluate";
import type { Page } from "../lib/types";
import { isSupportedContentType } from "../lib/verify";

const url = process.argv[2] || "https://www.serviceexperts.com";
const name = process.argv[3] || "Service Experts Heating & Air Conditioning";

const usageRows: UsageRow[] = [];
const usage: UsageStore = {
  spent: async () => {
    const cost = usageRows.reduce((s, r) => s + r.cost_usd, 0);
    const searches = usageRows.reduce((s, r) => s + r.web_search_requests, 0);
    return { runSpendUsd: cost, runSearches: searches, daySpendUsd: cost, daySearches: searches };
  },
  record: async (row) => {
    usageRows.push(row);
    console.log(`usage ${row.stage} [${row.model}]: in=${row.input_tokens} out=${row.output_tokens} searches=${row.web_search_requests} fetches=${row.web_fetch_requests} cost=$${row.cost_usd.toFixed(5)} (${row.outcome})`);
  },
};

function countSchema(schema: unknown): { optional: number; unions: number } {
  let optional = 0;
  let unions = 0;
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const o = n as Record<string, unknown>;
    if (o.anyOf || Array.isArray(o.type)) unions++;
    if (o.type === "object" && o.properties) {
      const req = new Set((o.required as string[]) ?? []);
      optional += Object.keys(o.properties as object).filter((k) => !req.has(k)).length;
    }
    Object.values(o).forEach(walk);
  };
  walk(schema);
  return { optional, unions };
}

async function main() {
  for (const k of ["GROQ_API_KEY", "TAVILY_API_KEY"]) if (!process.env[k]) throw new Error(`${k} is not set (put it in .env.local)`);
  const out: Record<string, unknown> = { models: { extract: MODEL, light: LIGHT_MODEL }, company: { url, name }, started_at: new Date().toISOString() };
  const ctx = { runId: "spike", deadline: Date.now() + 240_000, usage, log: (l: string) => console.log(l) };

  out.schema_check = countSchema(toStrictJsonSchema(FactsSchema));
  console.log("schema:", out.schema_check, "(strict mode: every field required, no optional fields)");

  // 1-2. Gather (code fetches pages; Tavily search) and capture
  const g = await gatherCompany(ctx, { name, website_url: url, lead_url: "", city: "", state: "" });
  out.gather = {
    searches: g.searches,
    pages: g.pages.map((p) => ({ url: p.url, via: p.via, content_type: p.content_type, error: p.error, text_chars: p.text.length, text_preview: p.text.slice(0, 500), text: p.text })),
  };

  // 3. Extract (strict json_schema, zod-validated)
  const pages = new Map<string, Page>();
  const local = new Map<string, string>();
  const forModel = g.pages
    .filter((p) => !p.error && p.text)
    .map((p, i) => {
      const id = `page${i + 1}`;
      const supported = isSupportedContentType(p.content_type);
      pages.set(id, {
        id,
        url: p.url,
        registrable_domain: registrableDomain(p.url),
        content_type: p.content_type,
        text: sanitizePageText(p.text),
        text_status: supported ? "ok" : "unsupported_format",
        retrieved_at: p.retrieved_at,
        source_date: p.source_date,
      });
      local.set(`p${i + 1}`, id);
      return { localId: `p${i + 1}`, url: p.url, text: sanitizePageText(p.text), supported };
    });
  if (!forModel.length) {
    out.extraction_error = "no readable pages fetched";
  } else {
    try {
      const ex = await extractFacts(ctx, { name, website_url: url }, forModel);
      out.extraction = ex;
      // 4. Verify
      const company = { id: "spike", display_name: name, aliases: [ex.entity_name, ...ex.aliases], primary_domain: identityDomain(url) };
      let n = 0;
      const ev = evaluateExtraction(ex, pages, local, company, null, () => `f${++n}`, new Date());
      out.verifier_report = {
        facts: ev.facts.map((f) => ({ field: f.field, value: f.value, quote: f.quote, status: f.verification_status, reason: f.verification_reason })),
        financial: ev.financial.map((f) => ({ metric: f.metric, value: [f.value_low, f.value_high], currency: f.currency, period: f.period_type, source_type: f.source_type, quote: f.quote, status: f.verification_status, reason: f.verification_reason })),
      };
      const all = [...ev.facts, ...ev.financial];
      const passed = all.filter((f) => f.verification_status === "source_states").length;
      console.log(`verification: ${passed} of ${all.length} claims passed`);
      out.quote_pass_rate = all.length ? passed / all.length : null;
    } catch (e) {
      out.extraction_error = String(e);
    }
  }

  // Edge case: browser_search cannot be combined with structured outputs (expect 400).
  try {
    await new Groq({ maxRetries: 0 }).chat.completions.create({
      model: LIGHT_MODEL,
      max_completion_tokens: 200,
      messages: [{ role: "user", content: "Reply ok." }],
      tools: [{ type: "browser_search" } as never],
      response_format: { type: "json_schema", json_schema: { name: "ok", strict: true, schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } } },
    });
    out.edge_browser_search_with_schema = { status: 200, note: "accepted (docs say it should not be)" };
  } catch (e) {
    out.edge_browser_search_with_schema = { status: e instanceof Groq.APIError ? e.status : null, note: String(e).slice(0, 300) };
  }
  console.log("edge:", out.edge_browser_search_with_schema);

  // 5. Usage per call
  out.usage = usageRows;
  out.total_cost_usd = usageRows.reduce((s, r) => s + r.cost_usd, 0);
  writeFileSync("spike-output.json", JSON.stringify(out, null, 2));
  console.log(`wrote spike-output.json; tracked cost $${(out.total_cost_usd as number).toFixed(4)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
