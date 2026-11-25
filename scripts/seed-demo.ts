/**
 * Seed one clearly labeled DEMO run from fixture pages, with no API calls, so the UI can be
 * checked before an API key is approved. The facts go through the real evaluate, verify,
 * dedupe and score code; only the "model extraction" is hand-written.
 *
 *   npm run seed-demo
 */
import type { FactsExtraction } from "../lib/ai/schemas";
import { getDb, newId } from "../lib/db";
import * as repo from "../lib/db/repo";
import { registrableDomain } from "../lib/domains";
import { evaluateExtraction } from "../lib/evaluate";
import { rescoreRun } from "../lib/pipeline";
import { normalizeName } from "../lib/text";
import type { Criteria, Page } from "../lib/types";

const criteria: Criteria = {
  industry_key: "hvac",
  industry_keywords: ["hvac", "heating", "air conditioning"],
  synonyms: ["heating and cooling", "furnace", "heat pump"],
  adjacent_keywords: ["plumbing"],
  geography: { description: "United States", country: "US", states: [] },
  geography_required: true,
  size_metric: "ebitda",
  size_min: 2_000_000,
  size_max: 10_000_000,
  currency: "USD",
  size_required: true,
  ownership: { independent: "preferred", pe_backed: "neutral", vc_backed: "neutral", subsidiary: "neutral", public: "neutral", employee_owned: "neutral", unknown: "neutral" },
};

interface Fixture {
  name: string;
  url: string;
  state: string;
  pages: Array<{ url: string; text: string; content_type?: string }>;
  extraction: FactsExtraction;
}

const ex = (p: Partial<FactsExtraction>): FactsExtraction => ({ entity_name: "", aliases: [], hq_city: "", hq_state: "", facts: [], financial_facts: [], ...p });
const fin = (p: Partial<FactsExtraction["financial_facts"][number]>): FactsExtraction["financial_facts"][number] => ({
  entity_name_in_source: "",
  metric: "ebitda",
  adjusted: false,
  value_low: 0,
  value_high: 0,
  original_text: "",
  period_type: "annual",
  fiscal_year: "",
  as_of_date: "",
  source_type_suggestion: "company_reported",
  page_id: "p1",
  quote: "",
  ...p,
});

const FIXTURES: Fixture[] = [
  {
    name: "Northfield Comfort Systems (demo)",
    url: "https://northfield-comfort.invalid",
    state: "OH",
    pages: [
      {
        url: "https://northfield-comfort.invalid/about",
        text: "About Northfield Comfort Systems. Northfield Comfort Systems is a family-owned heating and cooling contractor founded in 1979. We install and service furnaces, heat pumps and air conditioning for homes and light commercial buildings. Headquarters: 410 Market Street, Dayton, OH 45402. Call (937) 555-0142. In fiscal 2025 the company reported EBITDA of $4.2 million on revenue of $31 million.",
      },
      {
        url: "https://news.example.org/dayton-hvac-2025",
        text: "Dayton business roundup. Northfield Comfort Systems reported adjusted EBITDA of $4.1 million for 2025, its owner said in an interview.",
      },
    ],
    extraction: ex({
      entity_name: "Northfield Comfort Systems",
      hq_city: "Dayton",
      hq_state: "OH",
      facts: [
        { field: "service", value: "HVAC installation and service", ownership_type: "not_applicable", page_id: "p1", quote: "We install and service furnaces, heat pumps and air conditioning" },
        { field: "hq_address", value: "410 Market Street, Dayton, OH 45402", ownership_type: "not_applicable", page_id: "p1", quote: "Headquarters: 410 Market Street, Dayton, OH 45402" },
        { field: "ownership", value: "family-owned", ownership_type: "independent", page_id: "p1", quote: "is a family-owned heating and cooling contractor" },
        { field: "phone", value: "(937) 555-0142", ownership_type: "not_applicable", page_id: "p1", quote: "Call (937) 555-0142" },
      ],
      financial_facts: [
        fin({ entity_name_in_source: "Northfield Comfort Systems", value_low: 4.2e6, value_high: 4.2e6, original_text: "$4.2 million", fiscal_year: "2025", quote: "the company reported EBITDA of $4.2 million" }),
        fin({ entity_name_in_source: "Northfield Comfort Systems", metric: "revenue", value_low: 31e6, value_high: 31e6, original_text: "$31 million", fiscal_year: "2025", quote: "on revenue of $31 million" }),
        fin({ entity_name_in_source: "Northfield Comfort Systems", adjusted: true, value_low: 4.1e6, value_high: 4.1e6, original_text: "$4.1 million", fiscal_year: "2025", source_type_suggestion: "news_report", page_id: "p2", quote: "Northfield Comfort Systems reported adjusted EBITDA of $4.1 million for 2025" }),
      ],
    }),
  },
  {
    name: "Ridgeline Mechanical (demo)",
    url: "https://ridgeline-mech.invalid",
    state: "TX",
    pages: [
      {
        url: "https://ridgeline-mech.invalid/",
        text: "Ridgeline Mechanical provides commercial HVAC and plumbing services across North Texas. Our office: 88 Industrial Blvd, Plano, TX 75074. Ridgeline Mechanical is a portfolio company of Example Capital Partners.",
      },
      {
        url: "https://www.bizbuysell.com/listing/demo-ridgeline",
        text: "Established commercial HVAC business in North Texas. Ridgeline Mechanical cash flow: $1.9M. Asking price available on request.",
      },
    ],
    extraction: ex({
      entity_name: "Ridgeline Mechanical",
      hq_city: "Plano",
      hq_state: "TX",
      facts: [
        { field: "service", value: "commercial HVAC", ownership_type: "not_applicable", page_id: "p1", quote: "provides commercial HVAC and plumbing services across North Texas" },
        { field: "hq_address", value: "88 Industrial Blvd, Plano, TX 75074", ownership_type: "not_applicable", page_id: "p1", quote: "Our office: 88 Industrial Blvd, Plano, TX 75074" },
        { field: "ownership", value: "PE-backed", ownership_type: "pe_backed", page_id: "p1", quote: "is a portfolio company of Example Capital Partners" },
      ],
      financial_facts: [
        // SDE on a broker listing: verifies, but cannot satisfy an EBITDA thesis.
        fin({ entity_name_in_source: "Ridgeline Mechanical", metric: "sde", value_low: 1.9e6, value_high: 1.9e6, original_text: "$1.9M", period_type: "unspecified", source_type_suggestion: "broker_listing", page_id: "p2", quote: "Ridgeline Mechanical cash flow: $1.9M" }),
      ],
    }),
  },
  {
    name: "Bluewater Air (demo)",
    url: "https://bluewater-air.invalid",
    state: "FL",
    pages: [
      {
        url: "https://bluewater-air.invalid/about-us",
        text: "Bluewater Air has kept Tampa cool since 2004. We repair and replace central air conditioning and heat pumps. 1200 Bay Road, Tampa, FL 33602.",
      },
    ],
    extraction: ex({
      entity_name: "Bluewater Air",
      hq_city: "Tampa",
      hq_state: "FL",
      facts: [
        { field: "service", value: "AC repair", ownership_type: "not_applicable", page_id: "p1", quote: "We repair and replace central air conditioning and heat pumps" },
        { field: "hq_address", value: "1200 Bay Road, Tampa, FL 33602", ownership_type: "not_applicable", page_id: "p1", quote: "1200 Bay Road, Tampa, FL 33602" },
      ],
      financial_facts: [
        // Invented quote: fails verification and earns nothing.
        fin({ entity_name_in_source: "Bluewater Air", value_low: 6e6, value_high: 6e6, original_text: "$6M", fiscal_year: "2025", quote: "Bluewater Air EBITDA was $6M in 2025" }),
      ],
    }),
  },
  {
    name: "Granite State Heating (demo)",
    url: "https://granitestate-heat.invalid",
    state: "NH",
    pages: [
      {
        url: "https://granitestate-heat.invalid/company",
        text: "Granite State Heating installs oil and gas furnaces across New Hampshire. Revenue reached $14 million in 2019 with EBITDA of $2.6 million. 5 Elm Street, Concord, NH 03301.",
      },
    ],
    extraction: ex({
      entity_name: "Granite State Heating",
      hq_city: "Concord",
      hq_state: "NH",
      facts: [
        { field: "service", value: "furnace installation", ownership_type: "not_applicable", page_id: "p1", quote: "installs oil and gas furnaces across New Hampshire" },
        { field: "hq_address", value: "5 Elm Street, Concord, NH 03301", ownership_type: "not_applicable", page_id: "p1", quote: "5 Elm Street, Concord, NH 03301" },
      ],
      financial_facts: [
        // In range, but stale (2019): needs checking, 15 points.
        fin({ entity_name_in_source: "Granite State Heating", value_low: 2.6e6, value_high: 2.6e6, original_text: "$2.6 million", fiscal_year: "2019", quote: "with EBITDA of $2.6 million" }),
      ],
    }),
  },
  {
    name: "Summit Climate Group (demo)",
    url: "https://summitclimate.invalid",
    state: "CO",
    pages: [
      {
        url: "https://summitclimate.invalid/investors",
        text: "Summit Climate Group, a heating and air conditioning company, generated EBITDA of $38 million in fiscal 2025. 900 Peak Ave, Denver, CO 80202.",
      },
    ],
    extraction: ex({
      entity_name: "Summit Climate Group",
      hq_city: "Denver",
      hq_state: "CO",
      facts: [
        { field: "description", value: "HVAC company", ownership_type: "not_applicable", page_id: "p1", quote: "a heating and air conditioning company" },
        { field: "hq_address", value: "900 Peak Ave, Denver, CO 80202", ownership_type: "not_applicable", page_id: "p1", quote: "900 Peak Ave, Denver, CO 80202" },
      ],
      financial_facts: [
        fin({ entity_name_in_source: "Summit Climate Group", value_low: 38e6, value_high: 38e6, original_text: "$38 million", fiscal_year: "2025", quote: "generated EBITDA of $38 million in fiscal 2025" }),
      ],
    }),
  },
];

async function main() {
  const db = await getDb();
  const runId = await repo.createRun(db, "demo", "DEMO DATA (fixture pages, not from the web): US HVAC businesses, $2M to $10M EBITDA", criteria);
  let position = 0;
  for (const fx of FIXTURES) {
    const domain = registrableDomain(fx.url);
    const companyId = await repo.upsertCompany(db, {
      display_name: fx.name,
      name_norm: normalizeName(fx.name),
      primary_domain: domain,
      website_url: fx.url,
      hq_city: fx.extraction.hq_city,
      hq_state: fx.state,
    });
    await repo.addRunCompany(db, runId, companyId, position++, {
      name: fx.name, website_url: fx.url, city: fx.extraction.hq_city, state: fx.state, reason: "demo fixture", lead_url: "", confirmed: true,
    });
    const pages = new Map<string, Page>();
    const local = new Map<string, string>();
    fx.pages.forEach((p, i) => {
      const page: Page = {
        id: newId("p_"),
        url: p.url,
        registrable_domain: registrableDomain(p.url),
        content_type: p.content_type ?? "text/plain",
        text: p.text,
        text_status: "ok",
        retrieved_at: new Date().toISOString(),
        source_date: null,
      };
      pages.set(page.id, page);
      local.set(`p${i + 1}`, page.id);
    });
    for (const p of pages.values()) await repo.savePage(db, runId, companyId, p);
    const company = { id: companyId, display_name: fx.name, aliases: [fx.extraction.entity_name], primary_domain: domain };
    await repo.updateCompanyProfile(db, companyId, { aliases: [fx.extraction.entity_name], hq_city: fx.extraction.hq_city, hq_state: fx.state });
    const { facts, financial } = evaluateExtraction(fx.extraction, pages, local, company, fx.state, () => newId("f_"), new Date());
    await repo.saveFacts(db, runId, facts, financial);
    await repo.setRunCompanyStatus(db, runId, companyId, "done", null);
  }
  await repo.appendLog(db, runId, ["demo run seeded from fixture pages; no web searches or API calls were made"]);
  await rescoreRun(db, runId, criteria);
  await repo.setRunStatus(db, runId, "complete", null);
  const view = await repo.runView(db, runId);
  for (const c of view!.companies as Array<Record<string, unknown>>) console.log(`${c.result_group}\t${c.score}\t${c.display_name}`);
  console.log(`demo run: /runs/${runId}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
