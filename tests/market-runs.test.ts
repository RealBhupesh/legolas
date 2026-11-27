import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as repo from "@/lib/db/repo";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { describeFilters, marketFiltersFromParams } from "@/lib/market/filters";
import { TX_HVAC } from "@/lib/market/import";
import { discoverMore } from "@/lib/pipeline";
import { criteria } from "./fixtures/builders";

async function memoryDb(): Promise<Db> {
  const pg = new PGlite();
  await pg.waitReady;
  const db: Db = {
    query: async (sql, params) => ({ rows: (await pg.query(sql, params as unknown[])).rows as never[] }),
    exec: async (sql) => void (await pg.exec(sql)),
  };
  await db.exec(SCHEMA_SQL);
  return db;
}

/** Four market companies: revenue midpoints $1M, $4M, $6M, $30M; one with a website. */
async function seedMarket(db: Db) {
  const rows: Array<[string, string, number, number, string | null]> = [
    ["a", "Alpha Air", 0.8e6, 1.2e6, null],
    ["b", "Bravo Mechanical", 3e6, 5e6, "bravo.example"],
    ["c", "Coastal Comfort", 5e6, 7e6, null],
    ["d", "Delta Climate", 20e6, 40e6, null],
  ];
  for (const [id, name, low, high, domain] of rows) {
    await db.query(
      `INSERT INTO companies (id, display_name, name_norm, primary_domain, website_url, hq_city, hq_state) VALUES ($1,$2,$3,$4,$5,'Houston','TX')`,
      [id, name, name.toLowerCase(), domain, domain ? `https://${domain}` : null],
    );
    await db.query(`INSERT INTO market_members (market, company_id) VALUES ($1,$2)`, [TX_HVAC, id]);
    await db.query(
      `INSERT INTO size_estimates (company_id, method, confidence, revenue_low, revenue_high, detail) VALUES ($1,'ppp','payroll record',$2,$3,'{}')`,
      [id, low, high],
    );
  }
}

describe("Market filters in plain words", () => {
  it("reads the Market page's query string and describes it", () => {
    const f = marketFiltersFromParams(new URLSearchParams("kind=business&revenue_min=2&revenue_max=10&sort=size&county=HARRIS"));
    expect(f.revenueMin).toBe(2e6);
    expect(f.revenueMax).toBe(10e6);
    expect(describeFilters(f)).toBe(
      "Texas HVAC contractors trading under a business name, in Harris County, estimated revenue overlapping $2M–$10M (largest estimate first)",
    );
    expect(marketFiltersFromParams(new URLSearchParams("kind=bogus&size=nope")).kind).toBe("");
  });
});

describe("a run started from a Market filter", () => {
  let db: Db;
  const before = process.env.RUN_COMPANY_LIMIT;
  beforeEach(async () => {
    db = await memoryDb();
    await seedMarket(db);
  });
  afterEach(() => {
    if (before === undefined) delete process.env.RUN_COMPANY_LIMIT;
    else process.env.RUN_COMPANY_LIMIT = before;
  });

  async function marketRun(query: string) {
    const filters = { ...marketFiltersFromParams(new URLSearchParams(query)), page: 1 };
    const id = await repo.createRun(db, "u1", "Texas HVAC, $2M to $10M revenue", criteria({ size_metric: "revenue", size_min: 2e6, size_max: 10e6 }));
    await repo.setRunStatus(db, id, "running", null, { market: { filters, summary: describeFilters(filters) } });
    return id;
  }
  const names = async (id: string) =>
    (await db.query<{ display_name: string }>(`SELECT c.display_name FROM run_companies rc JOIN companies c ON c.id=rc.company_id WHERE rc.run_id=$1 ORDER BY rc.position`, [id])).rows.map(
      (r) => r.display_name,
    );

  it("takes the filtered companies in the Market's order, with no web search", async () => {
    const id = await marketRun("revenue_min=2&revenue_max=10&sort=size");
    const out = await discoverMore(db, id);
    expect(out.status).toBe("running");
    expect(out.pending).toBe(2);
    expect(await names(id)).toEqual(["Coastal Comfort", "Bravo Mechanical"]);
    const candidate = (await db.query<{ candidate: repo.Candidate }>(`SELECT candidate FROM run_companies WHERE run_id=$1 AND company_id='b'`, [id])).rows[0].candidate;
    expect(candidate.website_url).toBe("https://bravo.example");
    expect(candidate.confirmed).toBe(true);
    expect(candidate.reason).toMatch(/^From the Market list: .*\$2M–\$10M/);
    const usage = await db.query(`SELECT * FROM api_usage`).catch(() => ({ rows: [] }));
    expect(usage.rows).toHaveLength(0);
  });

  it("stops at the run's company cap, and Continue adds the next ones without repeats", async () => {
    process.env.RUN_COMPANY_LIMIT = "2";
    const id = await marketRun("sort=size");
    await discoverMore(db, id);
    expect(await names(id)).toEqual(["Delta Climate", "Coastal Comfort"]);
    process.env.RUN_COMPANY_LIMIT = "3";
    await discoverMore(db, id);
    expect(await names(id)).toEqual(["Delta Climate", "Coastal Comfort", "Bravo Mechanical"]);
  });

  it("finishes with a plain reason when the filter matches nobody new", async () => {
    const id = await marketRun("revenue_min=100");
    const out = await discoverMore(db, id);
    expect(out.status).toBe("complete");
    expect(out.stopReason).toBe("No Market companies match this filter.");
  });
});
