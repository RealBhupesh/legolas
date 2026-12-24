import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { importTexasHvac } from "@/lib/market/import";
import { streamPppFile, type PppLoan } from "@/lib/market/ppp";
import { marketCompanies, marketStats } from "@/lib/market/view";
import { memoryDb } from "./fixtures/db";
import { portalFetch, registryFor, syntheticLicenses } from "./fixtures/portal";

afterEach(() => vi.unstubAllGlobals());

describe("Texas license import", () => {
  let db: Db;
  beforeEach(async () => {
    db = await memoryDb();
  });
  const rows = async <T>(sql: string) => (await db.query<T>(sql)).rows;

  it("links companies to licenses and the registry, and keeps their ids on a second import", async () => {
    const licenses = syntheticLicenses(200);
    vi.stubGlobal("fetch", portalFetch(licenses, [registryFor(licenses[1])]));
    const first = await importTexasHvac(db);
    expect(first).toMatchObject({ licenses: 200, licenses_changed: 200, companies: 192, companies_new: 192, franchise_matched: 1 });
    const before = await rows(`SELECT id, market_key FROM companies ORDER BY id`);

    const second = await importTexasHvac(db);
    expect(second).toMatchObject({ licenses_changed: 0, companies_new: 0, franchise_matched: 1 });
    expect(await rows(`SELECT id, market_key FROM companies ORDER BY id`)).toEqual(before);
    expect(await rows(`SELECT display_name, license_count, sole_proprietor, formed_on::text, hq_city FROM companies WHERE formed_on IS NOT NULL`)).toEqual([
      { display_name: "Bravo B Air Conditioning LLC", license_count: 2, sole_proprietor: false, formed_on: "1998-03-04", hq_city: "Waco" },
    ]);
    expect(await rows(`SELECT source, COUNT(*)::int AS n FROM company_sources GROUP BY source ORDER BY source`)).toEqual([
      { source: "tx_comptroller_franchise", n: 1 },
      { source: "tx_tdlr_ac_contractor", n: 200 },
    ]);
  });

  it("drops the registry link and its details when the registry no longer lists the company", async () => {
    const licenses = syntheticLicenses(20);
    vi.stubGlobal("fetch", portalFetch(licenses, [registryFor(licenses[1])]));
    await importTexasHvac(db);
    vi.stubGlobal("fetch", portalFetch(licenses, []));
    await importTexasHvac(db);
    expect(await rows(`SELECT 1 FROM company_sources WHERE source='tx_comptroller_franchise'`)).toEqual([]);
    expect(await rows(`SELECT 1 FROM companies WHERE formed_on IS NOT NULL OR identity_keys ? 'tx_taxpayer_number'`)).toEqual([]);
  });

  it("accepts a license number repeated in the source file", async () => {
    const licenses = syntheticLicenses(10);
    licenses[3] = { ...licenses[3], license_number: licenses[2].license_number };
    vi.stubGlobal("fetch", portalFetch(licenses, []));
    await importTexasHvac(db);
    expect(await rows(`SELECT 1 FROM company_sources`)).toHaveLength(9);
  });

  it("pages through every company once, and serves cached totals only for the same version", async () => {
    vi.stubGlobal("fetch", portalFetch(syntheticLicenses(200), []));
    await importTexasHvac(db);
    const seen: string[] = [];
    for (let page = 1; page <= 4; page++) seen.push(...(await marketCompanies(db, { page })).companies.map((c) => c.id as string));
    expect(new Set(seen).size).toBe(192);

    expect((await marketStats(db, "v1")).companies).toBe(192);
    await db.query(`UPDATE market_members SET active=false WHERE company_id=$1`, [seen[0]]);
    expect((await marketStats(db, "v1")).companies).toBe(192);
    expect((await marketStats(db, "v2")).companies).toBe(191);
    expect((await marketStats(db)).companies).toBe(191);
  });
});

describe("PPP file parsing", () => {
  const HEADER =
    "LoanNumber,DateApproved,ProcessingMethod,BorrowerName,BorrowerAddress,BorrowerCity,BorrowerState,BorrowerZip,InitialApprovalAmount,CurrentApprovalAmount,PAYROLL_PROCEED,JobsReported,NAICSCode,BusinessType,BusinessAgeDescription,ProjectCountyName,ForgivenessAmount";
  const loan = (n: number, address: string, state = "TX") => `${n},04/10/2020,PPP,FIRM ${n},${address},WACO,${state},76701,1,1,1,1,238220,,,MCLENNAN,1`;

  it.each(["TX", "CA"])("keeps reading after a %s record whose quoted address spans two lines", async (state) => {
    const body = [HEADER, loan(1, '"1 MAIN ST\nSTE ""2"""', state), loan(2, "3 ELM"), loan(3, '"4 OAK, STE 5"')].join("\r\n");
    vi.stubGlobal("fetch", async () => new Response(body));
    const kept: PppLoan[] = [];
    const r = await streamPppFile("f.csv", (l) => l.BorrowerState === "TX", (l) => kept.push(l));
    expect(r.rows).toBe(3);
    expect(kept.map((l) => l.LoanNumber)).toEqual(state === "TX" ? ["1", "2", "3"] : ["2", "3"]);
    if (state === "TX") expect(kept[0].BorrowerAddress).toBe('1 MAIN ST\nSTE "2"');
  });
});
