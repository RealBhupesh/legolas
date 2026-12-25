import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { groupLicenses, marketKey, matchFranchise, storeSourceRecords } from "@/lib/market/import";
import { countyFromCode, displayName, looksLikePersonName, normalizeCounty, texasRecord, TX_COUNTIES, type FranchiseRow, type LicenseRow } from "@/lib/market/texas";
import { oregonRecord, withRegistrations } from "@/lib/market/oregon";
import { washingtonRecord, withFirstRegistration } from "@/lib/market/washington";
import { distinctiveName } from "@/lib/market/import";
import { judgeHomepage } from "@/lib/market/websites";

const lic = (p: Partial<LicenseRow> & { license_number: string }) => texasRecord({ license_type: "A/C Contractor", license_subtype: "BC", ...p });
const fr = (p: Partial<FranchiseRow> & { taxpayer_number: string; taxpayer_name: string }): FranchiseRow => ({ taxpayer_state: "TX", right_to_transact_business_code: "A", ...p });

describe("Texas counties", () => {
  it("maps Comptroller codes to counties by alphabetical position", () => {
    expect(TX_COUNTIES).toHaveLength(254);
    expect(countyFromCode("15")).toBe("BEXAR");
    expect(countyFromCode("101")).toBe("HARRIS");
    expect(countyFromCode("227")).toBe("TRAVIS");
    expect(countyFromCode("246")).toBe("WILLIAMSON");
    // The "Mc" counties sort as spelled: Waco's code is 161.
    expect(countyFromCode("154")).toBe("MADISON");
    expect(countyFromCode("161")).toBe("MCLENNAN");
    expect(countyFromCode("163")).toBe("MEDINA");
    expect(countyFromCode("105")).toBe("HAYS");
    expect(countyFromCode("0")).toBeNull();
    expect(countyFromCode("255")).toBeNull();
  });
  it("normalizes spelling variants and rejects non-Texas values", () => {
    expect(normalizeCounty("Mc Lennan")).toBe("MCLENNAN");
    expect(normalizeCounty("fort bend")).toBe("FORT BEND");
    expect(normalizeCounty("OUT OF STATE")).toBeNull();
  });
});

describe("grouping licenses into companies", () => {
  it("one company per business name and county; several licenses can share one", () => {
    const { groups } = groupLicenses([
      lic({ license_number: "1", business_name: "COMFORT AIR LLC", business_county: "HARRIS", owner_name: "DOE, JOHN" }),
      lic({ license_number: "2", business_name: "Comfort Air, L.L.C.", business_county: "HARRIS", owner_name: "ROE, JANE" }),
      lic({ license_number: "3", business_name: "COMFORT AIR LLC", business_county: "EL PASO", owner_name: "POE, AL" }),
    ]);
    expect(groups.size).toBe(2);
    const harris = groups.get(marketKey("TX", "COMFORT AIR LLC", "HARRIS")!)!;
    expect(harris.licenses.map((l) => l.id)).toEqual(["1", "2"]);
    expect(harris.soleProprietor).toBe(false);
  });
  it("flags license holders trading under their own name", () => {
    expect(looksLikePersonName("WOLF, JAMES R", "WOLF, JAMES R")).toBe(true);
    expect(looksLikePersonName("JAMES R WOLF", "WOLF, JAMES R")).toBe(true);
    expect(looksLikePersonName("GREAT AIR", "FLORES, ABELARDO")).toBe(false);
  });
  it("falls back to the holder's name and counts licenses with no name at all", () => {
    const { groups, droppedNoName } = groupLicenses([
      lic({ license_number: "4", owner_name: "JOHNSON, LELAN RAY" }),
      lic({ license_number: "5" }),
    ]);
    expect(groups.size).toBe(1);
    expect(droppedNoName).toBe(1);
  });
  it("formats names for display", () => {
    expect(displayName("WOLF, JAMES R")).toBe("James R Wolf");
    expect(displayName("ACME HVAC SERVICES LLC")).toBe("Acme HVAC Services LLC");
    expect(displayName("COLAIR, INC.")).toBe("Colair, Inc.");
  });
});

describe("registry matching", () => {
  const { groups } = groupLicenses([
    lic({ license_number: "1", business_name: "GREAT AIR", business_county: "NUECES", owner_name: "FLORES, ABELARDO" }),
    lic({ license_number: "2", business_name: "COOL BREEZE", business_county: "HARRIS", owner_name: "X, Y" }),
    lic({ license_number: "3", business_name: "ALAMO AIR", business_county: "BEXAR", owner_name: "Z, Q" }),
  ]);
  it("matches exact name in the same county, ignoring legal suffixes", () => {
    const { matches } = matchFranchise(groups, [fr({ taxpayer_number: "t1", taxpayer_name: "GREAT AIR LLC", taxpayer_county_code: "178" })]);
    expect(matches.get(marketKey("TX", "GREAT AIR", "NUECES")!)?.basis).toBe("exact name + same county");
  });
  it("refuses a different county for a generic name", () => {
    const { matches } = matchFranchise(groups, [fr({ taxpayer_number: "t2", taxpayer_name: "COOL BREEZE INC", taxpayer_county_code: "20" })]);
    expect(matches.size).toBe(0);
  });
  it("accepts a different county for a distinctive name with one taxpayer", () => {
    const { groups: g2 } = groupLicenses([lic({ license_number: "9", business_name: "GINO'S AIRWORKS AND REFRIGERATION LLC", business_county: "EL PASO", owner_name: "L, G" })]);
    const { matches } = matchFranchise(g2, [fr({ taxpayer_number: "t9", taxpayer_name: "GINO'S AIRWORKS AND REFRIGERATION LLC", taxpayer_county_code: "227" })]);
    expect(matches.size).toBe(1);
  });
  it("links one taxpayer to one company, preferring the same county", () => {
    const { groups: g3 } = groupLicenses([
      lic({ license_number: "10", business_name: "JP MECHANICAL", business_county: "TARRANT", owner_name: "A, B" }),
      lic({ license_number: "11", business_name: "JP MECHANICAL", business_county: "BEXAR", owner_name: "C, D" }),
    ]);
    const { matches } = matchFranchise(g3, [fr({ taxpayer_number: "t10", taxpayer_name: "JP MECHANICAL LLC", taxpayer_county_code: "15" })]);
    expect([...matches.keys()]).toEqual([marketKey("TX", "JP MECHANICAL", "BEXAR")]);
  });
  it("judges distinctive names", async () => {
    const { distinctiveName } = await import("@/lib/market/import");
    expect(distinctiveName("JJ AIR")).toBe(false);
    expect(distinctiveName("TEXAS STAR SERVICES")).toBe(false);
    expect(distinctiveName("GINO'S AIRWORKS AND REFRIGERATION")).toBe(true);
    expect(distinctiveName("INNERGLOW MECHANICAL")).toBe(true);
  });
  it("leaves two out-of-county candidates unlinked rather than guessing", () => {
    const { matches, ambiguous } = matchFranchise(groups, [
      fr({ taxpayer_number: "t3", taxpayer_name: "ALAMO AIR LLC", taxpayer_county_code: "20" }),
      fr({ taxpayer_number: "t4", taxpayer_name: "ALAMO AIR INC", taxpayer_county_code: "43" }),
    ]);
    expect(matches.has(marketKey("TX", "ALAMO AIR", "BEXAR")!)).toBe(false);
    expect(ambiguous).toBe(1);
  });
  it("never matches a longer name that only starts the same", () => {
    const { matches } = matchFranchise(groups, [fr({ taxpayer_number: "t5", taxpayer_name: "GREAT AIR SOLUTIONS LLC", taxpayer_county_code: "178" })]);
    expect(matches.size).toBe(0);
  });
});

describe("reading a state's rows", () => {
  it("takes phone and address from an electrical license, and names no holder", () => {
    const r = texasRecord({
      license_type: "Electrical Contractor", license_number: "7", business_name: "BRIGHT WIRE LLC", owner_name: "BRIGHT WIRE LLC", business_county: "TRAVIS",
      business_telephone: "5125550100", business_address_line1: "1 MAIN ST", business_city_state_zip: "ROUND ROCK TX 78664-1234", license_expiration_date_mmddccyy: "03/04/2027",
    });
    expect(r).toMatchObject({ holder: null, sole: false, area: "TRAVIS", city: "ROUND ROCK", state: "TX", zip: "78664", phone: "5125550100", expires: "2027-03-04" });
    expect(texasRecord({ license_type: "Electrical Contractor", license_number: "8", business_name: "WOLF, JAMES R", owner_name: "WOLF, JAMES R" }).sole).toBe(true);
  });
  it("reads a Washington contractor", () => {
    expect(
      washingtonRecord({ businessname: "NORTH FORK HEATING LLC", contractorlicensenumber: "NORTHFH1", contractorlicensetypecode: "CC", city: "Spokane", state: "WA", licenseeffectivedate: "1994-02-03T00:00:00.000", licenseexpirationdate: "2027-01-31T00:00:00.000", primaryprincipalname: "Fork, Ann" }),
    ).toMatchObject({ area: "SPOKANE", holder: "FORK, ANN", since: "1994-02-03", expires: "2027-01-31", sole: false });
  });
});

describe("Oregon", () => {
  const lic = { licnbr: "C1", full_name: "CASCADE SPARK LLC", addr1: "1 MAIN ST", city: "Bend", state: "OR", zipcode: "97701", expiration_date: "7/1/2029" };
  const reg = { license_number: "9", full_name: "CASCADE SPARK, LLC", zip_code: "97701", phone_number: "5415550100", orig_regis_date: "02/16/1998", rmi_name: "PAT LEE SPARK JR" };
  it("adds the registration with the same name and zip", () => {
    expect(oregonRecord(withRegistrations([lic], [reg, { ...reg }, { ...reg, license_number: "8", zip_code: "97201" }])[0])).toMatchObject({
      id: "C1", area: "BEND", holder: "SPARK, PAT LEE", since: "1998-02-16", expires: "2029-07-01", phone: "5415550100", sole: false,
    });
  });
  it("adds nothing when two registrations fit", () => {
    expect(oregonRecord(withRegistrations([lic], [reg, { ...reg, license_number: "8" }])[0])).toMatchObject({ phone: null, holder: null, since: null });
  });
  it("does not take the word \"or\" for the state", () => {
    const co = { display_name: "Cascade Spark LLC", county: null, hq_city: null };
    const page = (s: string) => `Cascade Spark LLC, electrician. ${"Call or write to us today. ".repeat(12)} ${s}`;
    expect(judgeHomepage(page(""), "https://cascadespark.com/", co, "or-electrical").reason).toMatch(/does not mention Oregon/);
    expect(judgeHomepage(page("1 Main St, Bend, OR 97701"), "https://cascadespark.com/", co, "or-electrical").ok).toBe(true);
  });
});

describe("source records", () => {
  it("append a new row only when a record's content changes", async () => {
    const pg = new PGlite();
    const db: Db = {
      query: async (sql, params) => ({ rows: (await pg.query(sql, params as unknown[])).rows as never[] }),
      exec: async (sql) => void (await pg.exec(sql)),
    };
    await db.exec(SCHEMA_SQL);
    expect(await storeSourceRecords(db, "s", [{ id: "1", data: { a: 1 } }, { id: "2", data: { a: 2 } }])).toBe(2);
    expect(await storeSourceRecords(db, "s", [{ id: "1", data: { a: 1 } }, { id: "2", data: { a: 2 } }])).toBe(0);
    expect(await storeSourceRecords(db, "s", [{ id: "1", data: { a: 1, holder: "new" } }])).toBe(1);
    const n = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM source_records WHERE external_id='1'`);
    expect(n.rows[0].n).toBe(2);
  });
});

describe("website check", () => {
  const co = { display_name: "Lee Thompson Company", county: "HARRIS", hq_city: "Houston" };
  const body = (s: string) => `${s} ${"We repair and install air conditioning and heating systems for homes. ".repeat(4)}`;
  it("accepts a homepage that names the company, does HVAC work and is in Texas", () => {
    expect(judgeHomepage(body("The Lee Thompson Company, family owned in Houston, TX."), "https://leethompsonac.com/", co).ok).toBe(true);
  });
  it("rejects a same-name site with no HVAC work", () => {
    const text = `The Lee Thompson Company law office in Houston, Texas. ${"We handle wills and estates for families. ".repeat(8)}`;
    expect(judgeHomepage(text, "https://leethompsonlaw.com/", co)).toEqual({ ok: false, reason: "homepage is not about HVAC work" });
  });
  it("rejects an HVAC site outside Texas", () => {
    expect(judgeHomepage(body("Lee Thompson Company serving Denver, Colorado."), "https://leethompson.com/", co).reason).toMatch(/Texas/);
  });
  it("judges by the market's own trade and state", () => {
    const spark = { display_name: "Rainier Spark Company", county: null, hq_city: "Tacoma" };
    const page = `Rainier Spark Company. ${"Licensed electrician for homes and shops in Tacoma, Washington. ".repeat(5)}`;
    expect(judgeHomepage(page, "https://rainierspark.com/", spark, "wa-electrical").ok).toBe(true);
    expect(judgeHomepage(page, "https://rainierspark.com/", spark, "wa-hvac").reason).toBe("homepage is not about HVAC work");
  });
  it("does not let generic words in a domain stand in for the name", () => {
    const allAround = { display_name: "All Around Heat & Air, LLC", county: "ERATH", hq_city: "Stephenville" };
    const page = body("Martin's Heating and Air Conditioning serves all around Stephenville, Texas. Heat and air experts.");
    expect(judgeHomepage(page, "https://www.martinsheatingandairconditioning.com/", allAround).ok).toBe(false);
    const airOfTexas = { display_name: "Air Of Texas LLC", county: "HARRIS", hq_city: "Spring" };
    expect(judgeHomepage(body("AC Texas: air conditioning across Texas."), "https://www.actexas.us/", airOfTexas).ok).toBe(false);
  });
  it("rejects a directory page that does not name the company", () => {
    expect(judgeHomepage(body("Find the best HVAC contractors in Houston, Texas."), "https://bestpros.com/", co).ok).toBe(false);
  });
});

describe("plumbing and roofing", () => {
  const page = (words: string) => `Cascade Works LLC, ${words}. ${"Call or write to us today. ".repeat(12)} 1 Main St, Spokane, WA 99201`;
  const co = { display_name: "Cascade Works LLC", county: null, hq_city: "Spokane" };
  it("accept a website only when it is about the trade", () => {
    expect(judgeHomepage(page("roof replacement and gutters"), "https://cascadeworks.com/", co, "wa-roofing").ok).toBe(true);
    expect(judgeHomepage(page("drain cleaning and water heaters"), "https://cascadeworks.com/", co, "wa-roofing").ok).toBe(false);
    expect(judgeHomepage(page("drain cleaning and water heaters"), "https://cascadeworks.com/", co, "wa-plumbing").ok).toBe(true);
  });
  it("dates a Washington plumber from the firm's first registration, not the 2021 license", () => {
    const row = { businessname: "OLD PIPES LLC", contractorlicensenumber: "OLDPIPL1", contractorlicensetypecode: "PC", ubi: "600000001", licenseeffectivedate: "2021-07-01T00:00:00.000" };
    const all = [row, { ubi: "600000001", licenseeffectivedate: "1988-05-02T00:00:00.000" }, { ubi: "600000002", licenseeffectivedate: "1970-01-01T00:00:00.000" }];
    expect(washingtonRecord(withFirstRegistration([row], all)[0]).since).toBe("1988-05-02");
    expect(washingtonRecord(withFirstRegistration([{ ...row, ubi: undefined }], all)[0]).since).toBe("2021-07-01");
  });
  it("words of the trade do not make a name distinctive", () => {
    expect(distinctiveName("Quality Plumbing & Rooter LLC")).toBe(false);
    expect(distinctiveName("Best Roofing Exteriors LLC")).toBe(false);
    expect(distinctiveName("Snoqualmie Roofing LLC")).toBe(true);
  });
});
