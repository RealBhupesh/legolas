import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { importMarket } from "@/lib/market/import";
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
    const first = await importMarket(db);
    expect(first).toMatchObject({ licenses: 200, licenses_changed: 200, companies: 192, companies_new: 192, franchise_matched: 1 });
    const before = await rows(`SELECT id, market_key FROM companies ORDER BY id`);

    const second = await importMarket(db);
    expect(second).toMatchObject({ licenses_changed: 0, companies_new: 0, franchise_matched: 1 });
    expect(await rows(`SELECT id, market_key FROM companies ORDER BY id`)).toEqual(before);
    expect(await rows(`SELECT c.display_name, m.license_count, c.sole_proprietor, c.formed_on::text, c.hq_city FROM companies c JOIN market_members m ON m.company_id=c.id WHERE c.formed_on IS NOT NULL`)).toEqual([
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
    await importMarket(db);
    vi.stubGlobal("fetch", portalFetch(licenses, []));
    await importMarket(db);
    expect(await rows(`SELECT 1 FROM company_sources WHERE source='tx_comptroller_franchise'`)).toEqual([]);
    expect(await rows(`SELECT 1 FROM companies WHERE formed_on IS NOT NULL OR identity_keys ? 'tx_taxpayer_number'`)).toEqual([]);
  });

  it("accepts a license number repeated in the source file", async () => {
    const licenses = syntheticLicenses(10);
    licenses[3] = { ...licenses[3], license_number: licenses[2].license_number };
    vi.stubGlobal("fetch", portalFetch(licenses, []));
    await importMarket(db);
    expect(await rows(`SELECT 1 FROM company_sources`)).toHaveLength(9);
  });

  it("keeps one record for a firm in two markets, with each market's licenses and details", async () => {
    const [hvac] = syntheticLicenses(2).slice(1);
    vi.stubGlobal("fetch", portalFetch([hvac], [registryFor(hvac)]));
    await importMarket(db, "tx-hvac");
    const electrical = { ...hvac, license_type: "Electrical Contractor", license_number: "55", license_subtype: "EC", owner_name: hvac.business_name, business_telephone: "2545550100" };
    vi.stubGlobal("fetch", portalFetch([electrical], []));
    expect(await importMarket(db, "tx-electrical")).toMatchObject({ companies: 1, companies_new: 0 });
    vi.stubGlobal("fetch", portalFetch([hvac], [registryFor(hvac)]));
    await importMarket(db, "tx-hvac");
    expect(await rows(`SELECT phone, formed_on::text FROM companies`)).toEqual([{ phone: "2545550100", formed_on: "1998-03-04" }]);
    expect(await rows(`SELECT market, licenses, jsonb_array_length(holders) AS holders FROM market_members ORDER BY market`)).toEqual([
      { market: "tx-electrical", licenses: ["55"], holders: 0 },
      { market: "tx-hvac", licenses: [hvac.license_number], holders: 1 },
    ]);
  });

  it("imports Washington by city, and filters it by city and first licensed date", async () => {
    const wa = (n: number, city: string, since: string) => ({ businessname: "COOL AIR LLC", contractorlicensenumber: `COOL${n}`, contractorlicensetypecode: "CC", city, state: "WA", phonenumber: "5095550100", licenseeffectivedate: `${since}T00:00:00.000`, primaryprincipalname: "DOE, JANE" });
    const asked: string[] = [];
    const serve = portalFetch([wa(1, "SPOKANE", "1995-01-01"), wa(2, "Tacoma", "2015-01-01")] as never, []);
    vi.stubGlobal("fetch", (u: URL) => (asked.push(String(u)), serve(u)));
    expect(await importMarket(db, "wa-hvac")).toMatchObject({ companies: 2, out_of_state: 0, franchise_rows_fetched: 0 });
    expect(asked.every((u) => u.startsWith("https://data.wa.gov/"))).toBe(true);
    const found = async (f: object) => (await marketCompanies(db, { market: "wa-hvac", ...f })).companies.map((c) => c.hq_city);
    expect(await found({ county: "TACOMA" })).toEqual(["Tacoma"]);
    expect(await found({ formedBefore: 2000 })).toEqual(["Spokane"]);
    expect((await marketCompanies(db, {})).total).toBe(0);
  });

  it("refuses an empty answer from the portal instead of marking every firm as gone", async () => {
    vi.stubGlobal("fetch", portalFetch(syntheticLicenses(5), []));
    await importMarket(db);
    vi.stubGlobal("fetch", portalFetch([], []));
    await expect(importMarket(db)).rejects.toThrow(/Nothing was changed/);
    expect((await marketStats(db)).companies).toBe(5);
  });

  it("moves license details out of the company record when an older database is opened", async () => {
    await db.query(`INSERT INTO companies (id, display_name, name_norm, market_key, identity_keys) VALUES ('o','Old Air','old air','tx-hvac|old air|HARRIS',$1)`, [
      JSON.stringify({ market: "tx-hvac", name: "old air", sole_proprietor: false, tx_ac_licenses: ["1", "2"], tx_ac_license_holders: ["DOE, JANE"], tx_ac_classes: ["A"], tx_ac_expires: "2027-01-01" }),
    ]);
    await db.query(`INSERT INTO market_members (market, company_id) VALUES ('tx-hvac','o')`);
    for (let i = 0; i < 2; i++) await db.exec(SCHEMA_SQL);
    expect(await rows(`SELECT c.market_key, c.identity_keys, m.licenses, m.holders, m.classes, m.license_count, m.expires_on::text FROM companies c JOIN market_members m ON m.company_id=c.id`)).toEqual([
      { market_key: "tx|old air|HARRIS", identity_keys: { name: "old air", sole_proprietor: false }, licenses: ["1", "2"], holders: ["DOE, JANE"], classes: ["A"], license_count: 2, expires_on: "2027-01-01" },
    ]);
  });

  it("pages through every company once, and serves cached totals only for the same version", async () => {
    vi.stubGlobal("fetch", portalFetch(syntheticLicenses(200), []));
    await importMarket(db);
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
