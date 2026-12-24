import { PGlite } from "@electric-sql/pglite";
import type { Db } from "../../lib/db";
import * as repo from "../../lib/db/repo";
import { SCHEMA_SQL } from "../../lib/db/schema";
import { normalizeName } from "../../lib/text";
import { criteria, fact, fin, page } from "./builders";

const names = [
  "Amber Heating", "Bayview Mechanical", "Cypress Heating", "Dovetail Mechanical",
  "Evergreen Heating", "Fairfield Mechanical", "Goldfinch Heating", "Harbor Mechanical",
  "Ivy Heating", "Juniper Mechanical", "Kestrel Heating", "Linden Mechanical",
];

export async function rescoreFixture(count: number, merge = false) {
  const pg = new PGlite();
  const queries = { total: 0, evidence: 0 };
  const db: Db = {
    query: async (sql, params) => {
      queries.total++;
      if (/^\s*SELECT\b.*\bFROM (pages|facts|financial_facts) WHERE run_id=\$1 AND company_id = ANY\(\$2/s.test(sql)) queries.evidence++;
      return { rows: (await pg.query(sql, params as unknown[])).rows as never[] };
    },
    exec: async (sql) => { await pg.exec(sql); },
  };
  await db.exec(SCHEMA_SQL);
  const thesis = criteria();
  const runId = await repo.createRun(db, "fixture", "Synthetic rescore benchmark", thesis);
  const ids: string[] = [];
  const fiscalYear = new Date().getUTCFullYear() - 1;
  for (let i = 0; i < count; i++) {
    const name = names[i % names.length] + (i >= names.length ? ` ${i}` : "");
    const addressIndex = merge && i === 1 ? 0 : i;
    const address = `${100 + addressIndex} River Street, Dayton, OH 45402`;
    const phone = `937-555-${String(100 + addressIndex).padStart(4, "0")}`;
    const domain = `synthetic${i}.example`;
    const website = `https://${domain}/`;
    const companyId = await repo.upsertCompany(db, {
      display_name: name, name_norm: normalizeName(name), primary_domain: domain,
      website_url: website, hq_city: "Dayton", hq_state: "OH",
    });
    ids.push(companyId);
    await repo.addRunCompany(db, runId, companyId, i, {
      name, website_url: website, city: "Dayton", state: "OH", reason: "synthetic fixture", lead_url: "", confirmed: true,
    });
    const pageId = `fixture-page-${i}`;
    const service = "install furnaces and air conditioning";
    const evidenceName = merge && i === 1 ? names[0] : name;
    const quote = `${evidenceName} reported EBITDA of $4 million in ${fiscalYear}`;
    const leadsToMerge = merge && i < 2;
    const hasReportedAmount = merge ? i === 1 : i !== 0;
    await repo.savePage(db, runId, companyId, page({
      id: pageId, url: website, registrable_domain: domain,
      text: `${name}: We ${service}. Visit us at ${address}. Call ${phone}. ${hasReportedAmount ? quote + "." : ""} ` +
        "We serve homes and local businesses. Our technicians are on call year-round. ".repeat(150),
    }));
    await repo.saveFacts(db, runId, [
      fact({ company_id: companyId, page_id: pageId, field: "service", value: service, quote: service }),
      fact({ company_id: companyId, page_id: pageId, field: "phone", value: phone, quote: `Call ${phone}` }),
      fact({ company_id: companyId, page_id: pageId, field: "hq_address", value: address, quote: address }),
    ], [
      ...(hasReportedAmount ? [
        fin({ company_id: companyId, page_id: pageId, source_url: website, fiscal_year: fiscalYear,
          entity_name_in_source: evidenceName, quote, value_low: 4e6, value_high: 4e6 }),
      ] : []),
      // These stale cached rows must be removed, not resurrected by the optimization.
      ...(i === 0 || (leadsToMerge && i === 1) ? [
        fin({ company_id: companyId, page_id: null, source_type: "our_calculation", fiscal_year: fiscalYear }),
      ] : []),
    ]);
    await repo.setRunCompanyStatus(db, runId, companyId, "done", null);
  }
  return { db, queries, thesis, runId, ids, close: () => pg.close() };
}
