import type { Db } from "../db";
import * as repo from "../db/repo";
import { describeFilters, marketFiltersFromParams } from "./filters";
import { marketCompanies, type MarketFilters } from "./view";

export { describeFilters, marketFiltersFromParams };

/**
 * A run can start from a Market filter instead of a web search: its candidates are the
 * filtered companies, in the Market page's order, up to the run's company cap. The filter is
 * kept on the run (cursor.market) so Continue takes the next companies from the same list.
 */

export interface MarketSeed {
  filters: MarketFilters;
  summary: string;
}

/**
 * Add the next Market companies to the run, skipping ones already in it, until the run holds
 * `cap` companies. Returns how many were added and how many the filter matched in all.
 */
export async function seedFromMarket(db: Db, runId: string, seed: MarketSeed, cap: number, lines: string[]): Promise<{ added: number; total: number }> {
  const inRun = new Set(
    (await db.query<{ company_id: string }>(`SELECT company_id FROM run_companies WHERE run_id=$1`, [runId])).rows.map((r) => r.company_id),
  );
  let count = inRun.size;
  let added = 0;
  let total = 0;
  for (let page = 1; count < cap; page++) {
    const list = await marketCompanies(db, { ...seed.filters, page });
    total = list.total;
    if (!list.companies.length) break;
    for (const c of list.companies as Array<{ id: string; display_name: string; website_url: string | null; primary_domain: string | null; hq_city: string | null; hq_state: string | null }>) {
      if (count >= cap) break;
      if (inRun.has(c.id)) continue;
      await repo.addRunCompany(db, runId, c.id, count, {
        name: c.display_name,
        website_url: c.primary_domain ? (c.website_url ?? "") : "",
        city: c.hq_city ?? "",
        state: c.hq_state ?? "",
        reason: `From the Market list: ${seed.summary}`,
        lead_url: "",
        confirmed: !!c.primary_domain,
      });
      inRun.add(c.id);
      count++;
      added++;
      lines.push(`candidate: ${c.display_name}${c.primary_domain ? ` (${c.primary_domain})` : " (no website yet)"} [from Market]`);
    }
    if (page * list.page_size >= list.total) break;
  }
  lines.push(`Market list: ${seed.summary}; ${total} match, ${added} added to this run`);
  return { added, total };
}
