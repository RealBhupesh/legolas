import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as repo from "@/lib/db/repo";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { guessColumns, parseTable, toListRows } from "@/lib/list-csv";
import { createList, deleteList, listLists, listView, matchRow } from "@/lib/lists";
import { discoverMore } from "@/lib/pipeline";
import { criteria } from "./fixtures/builders";

describe("reading a company list", () => {
  it("reads quoted cells, line breaks inside quotes, Windows line ends and a byte order mark", () => {
    expect(parseTable('\uFEFFName,Notes\r\n"Smith, ""Bud"" & Sons","two\nlines"\r\n\r\nB,\r\n')).toEqual([["Name", "Notes"], ['Smith, "Bud" & Sons', "two\nlines"], ["B", ""]]);
  });
  it("reads rows pasted from a spreadsheet and semicolon files", () => {
    expect(parseTable("Company\tCity, ST\nA\tX, TX")).toEqual([["Company", "City, ST"], ["A", "X, TX"]]);
    expect(parseTable("Company;City\nA, Inc;X")).toEqual([["Company", "City"], ["A, Inc", "X"]]);
  });
  it("finds the columns other tools export, and keeps only rows with a name", () => {
    const t = parseTable("First Name,Company Name,Company Domain,HQ City,Company State,Phone Number\nJo,Alpha,alpha.com,Waco,TX,1\nJo,,x.com,,,");
    const cols = guessColumns(t[0]);
    expect(cols).toEqual({ name: 1, website: 2, city: 3, state: 4, phone: 5 });
    expect(toListRows(t.slice(1), cols)).toEqual([{ name: "Alpha", website: "alpha.com", city: "Waco", state: "TX", phone: "1" }]);
    expect(guessColumns(["foo", "bar"]).name).toBe(-1);
  });
});

describe("matching a row to a known company", () => {
  const k = (id: string, p: object = {}) => ({ id, name_norm: "hopper climate", primary_domain: null, hq_city: "Waco", hq_state: "TX", ...p });
  const row = (p: object = {}) => ({ name: "hopper climate", domain: null, city: null, state: null, ...p });
  it("matches on website, then name and city, then a distinctive name", () => {
    expect(matchRow(row({ name: "x", domain: "h.com" }), [k("a", { primary_domain: "h.com" })])?.basis).toBe("same website");
    expect(matchRow(row({ city: "waco", state: "TX" }), [k("a"), k("b", { hq_city: "Hico" })])?.id).toBe("a");
    expect(matchRow(row({ name: "hopperton climate" }), [k("a", { name_norm: "hopperton climate" })])?.basis).toBe("same distinctive name");
  });
  it("does not guess", () => {
    expect(matchRow(row(), [k("a"), k("b")])).toBeNull();
    expect(matchRow(row({ city: "Hico", state: "TX" }), [k("a")])).toBeNull();
    expect(matchRow(row({ state: "WA" }), [k("a")])).toBeNull();
    expect(matchRow(row({ domain: "other.com" }), [k("a", { primary_domain: "h.com" })])).toBeNull();
    expect(matchRow(row({ name: "air pros" }), [k("a", { name_norm: "air pros" })])).toBeNull();
  });
});

describe("imported lists", () => {
  let db: Db;
  const ann = { id: "u1", role: "member" };
  beforeEach(async () => {
    const pg = new PGlite();
    await pg.waitReady;
    db = { query: async (sql, params) => ({ rows: (await pg.query(sql, params as unknown[])).rows as never[] }), exec: async (sql) => void (await pg.exec(sql)) };
    await db.exec(SCHEMA_SQL);
    await db.query(`INSERT INTO users (id, email, name, role, password_hash) VALUES ('u1','a@x.co','Ann','member','x'), ('u2','b@x.co','Bob','member','x')`);
    await db.query(`INSERT INTO companies (id, display_name, name_norm, hq_city, hq_state) VALUES ('known','HOPPER CLIMATE LLC','hopper climate','WACO','TX')`);
  });
  const rows = [
    { name: "Hopper Climate, LLC", city: "Waco", state: "Texas" },
    { name: "Zed Mechanical", website: "zedmech.com", city: "Hico", state: "TX" },
    { name: "Zed Mechanical", website: "https://www.zedmech.com/", city: "Hico", state: "TX" },
    { name: "Yelped Air", website: "yelp.com/biz/yelped" },
  ];

  it("links known companies, adds the rest once, and never treats a directory page as a website", async () => {
    const r = await createList(db, "u1", "Broker list", rows);
    expect(r).toMatchObject({ companies: 3, matched: 1 });
    const v = await listView(db, r.id);
    expect(v!.companies).toMatchObject([{ id: "known", basis: "same name and city" }, { display_name: "Zed Mechanical", website: "https://zedmech.com", primary_domain: null, basis: null }, { display_name: "Yelped Air", website: null }]);
    // Importing the same file again finds every company.
    expect(await createList(db, "u1", "Again", rows.slice(0, 2))).toMatchObject({ companies: 2, matched: 2 });
    expect((await listLists(db)).map((l) => (l as { companies: number }).companies).sort()).toEqual([2, 3]);
  });

  it("starts a run from the list, unchecked companies first, using the listed website until it is checked", async () => {
    const { id } = await createList(db, "u1", "Broker list", rows);
    const before = process.env.RUN_COMPANY_LIMIT;
    process.env.RUN_COMPANY_LIMIT = "2";
    const start = async () => {
      const run = await repo.createRun(db, "u1", "Texas HVAC", criteria());
      await repo.setRunStatus(db, run, "running", null, { list: { id, name: "Broker list" } });
      await discoverMore(db, run);
      return run;
    };
    try {
      const first = await repo.nextPending(db, await start(), 5);
      expect(first.map((c) => c.display_name)).toEqual(["HOPPER CLIMATE LLC", "Zed Mechanical"]);
      expect(first[1]).toMatchObject({ primary_domain: "zedmech.com", candidate: { website_url: "https://zedmech.com", reason: 'From the list "Broker list"' } });
      await db.query(`UPDATE run_companies SET status='done'`);
      expect((await repo.nextPending(db, await start(), 5)).map((c) => c.display_name)).toEqual(["Yelped Air", "HOPPER CLIMATE LLC"]);
      // A website a run has already rejected for this company is not put back.
      await repo.rejectCompanyDomain(db, first[1].company_id, "zedmech.com");
      await db.query(`UPDATE run_companies SET status='done'`);
      await start();
      expect((await db.query(`SELECT primary_domain FROM companies WHERE id=$1`, [first[1].company_id])).rows).toEqual([{ primary_domain: null }]);
    } finally {
      if (before === undefined) delete process.env.RUN_COMPANY_LIMIT;
      else process.env.RUN_COMPANY_LIMIT = before;
    }
  });

  it("lets only its owner or an admin delete a list, and keeps the companies", async () => {
    const { id } = await createList(db, "u1", "L", rows);
    expect(await deleteList(db, id, { id: "u2", role: "member" })).toBe(false);
    expect(await deleteList(db, id, ann)).toBe(true);
    expect(await listView(db, id)).toBeNull();
    expect((await db.query(`SELECT 1 FROM companies`)).rows).toHaveLength(3);
  });
});
