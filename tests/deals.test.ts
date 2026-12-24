import { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as deals from "@/lib/db/deals";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { cachedJson } from "@/lib/http";
import { marketFiltersFromParams } from "@/lib/market/filters";
import { marketChanges, TX_HVAC } from "@/lib/market/import";
import { marketCompanies } from "@/lib/market/view";

let db: Db;
const ann = { id: "u1", role: "member" };
const bob = { id: "u2", role: "member" };
const admin = { id: "u3", role: "admin" };

beforeAll(async () => {
  const pg = new PGlite();
  await pg.waitReady;
  db = {
    query: async (sql, params) => ({ rows: (await pg.query(sql, params as unknown[])).rows as never[] }),
    exec: async (sql) => void (await pg.exec(sql)),
  };
  await db.exec(SCHEMA_SQL);
  for (const [id, name, disabled] of [["u1", "Ann", false], ["u2", "Bob", false], ["u3", "Cy", false], ["u4", "Dee", true]])
    await db.query(`INSERT INTO users (id, email, name, role, password_hash, disabled) VALUES ($1, $1 || '@x.co', $2, 'member', 'x', $3)`, [id, name, disabled]);
  for (const [id, name] of [["a", "Alpha Air"], ["b", "Air Bravo"], ["c", "Coastal 100% Comfort"]]) {
    await db.query(`INSERT INTO companies (id, display_name, name_norm, county) VALUES ($1,$2,$3,'HARRIS')`, [id, name, name.toLowerCase().replace("%", "")]);
    await db.query(`INSERT INTO market_members (market, company_id) VALUES ($1,$2)`, [TX_HVAC, id]);
  }
});

describe("pipeline", () => {
  it("starts a company at the first stage and keeps its place when added twice", async () => {
    await deals.addShortlist(db, "a");
    expect(await deals.updateShortlist(db, "a", { stage: "contacted", owner_id: "u1" })).toBe(true);
    await deals.addShortlist(db, "a");
    const [row] = await deals.shortlistView(db);
    expect(row).toMatchObject({ company_id: "a", stage: "contacted", owner_name: "Ann", notes: 0 });
  });

  it("changes the stage and the owner independently, and null clears the owner", async () => {
    await deals.updateShortlist(db, "a", { stage: "in_talks" });
    expect((await deals.shortlistView(db))[0]).toMatchObject({ stage: "in_talks", owner_id: "u1" });
    await deals.updateShortlist(db, "a", { owner_id: null });
    expect((await deals.shortlistView(db))[0]).toMatchObject({ stage: "in_talks", owner_id: null });
  });

  it("reports a company that is not in the pipeline", async () => {
    expect(await deals.updateShortlist(db, "b", { stage: "new" })).toBe(false);
  });

  it("offers only people who can still sign in as owners", async () => {
    expect((await deals.listTeam(db)).map((t) => t.name)).toEqual(["Ann", "Bob", "Cy"]);
  });
});

describe("notes and saved views", () => {
  it("lets authors and admins delete a note, and nobody else", async () => {
    const first = await deals.addNote(db, "a", "u1", "Call in January");
    const second = await deals.addNote(db, "a", "u1", "Met the owner");
    expect(await deals.deleteNote(db, first, bob)).toBe(false);
    expect((await deals.companyView(db, "a"))!.notes).toHaveLength(2);
    expect(await deals.deleteNote(db, first, ann)).toBe(true);
    expect(await deals.deleteNote(db, second, admin)).toBe(true);
    expect((await deals.companyView(db, "a"))!.notes).toHaveLength(0);
  });

  it("applies the same rule to saved views, which everyone can see", async () => {
    const id = await deals.saveView(db, "u1", "Harris", "county=HARRIS");
    expect(await deals.listViews(db)).toEqual([{ id, name: "Harris", query: "county=HARRIS", user_id: "u1" }]);
    expect(await deals.deleteView(db, id, bob)).toBe(false);
    expect(await deals.deleteView(db, id, ann)).toBe(true);
  });
});

describe("company page and search", () => {
  it("returns null for an unknown company and an empty record for an unchecked one", async () => {
    expect(await deals.companyView(db, "nope")).toBeNull();
    expect(await deals.companyView(db, "b")).toMatchObject({ company: { display_name: "Air Bravo" }, size: null, shortlist: null, runs: [], facts: [], financial: [] });
  });

  it("puts names that start with the query first", async () => {
    expect((await deals.search(db, "air")).companies.map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("treats wildcard characters as plain text and ignores very short queries", async () => {
    expect((await deals.search(db, "%%")).companies).toEqual([]);
    expect((await deals.search(db, "a")).companies).toEqual([]);
    expect((await deals.search(db, "100%")).companies.map((c) => c.id)).toEqual(["c"]);
  });

  it("marks pipeline companies in the Market list and respects the export limit", async () => {
    const f = marketFiltersFromParams(new URLSearchParams(""));
    const all = await marketCompanies(db, f, null, 100);
    expect(all.companies.filter((c) => c.saved).map((c) => c.id)).toEqual(["a"]);
    expect((await marketCompanies(db, f, null, 2)).companies).toHaveLength(2);
  });
});

describe("license changes between imports", () => {
  const known = (id: string, licenses: string[], holders: string[], active = true) => ({ id, name: `Co ${id}`, licenses, holders, active }) as never;
  const row = (id: string, licenses: string[], holders: string[]) => ({ id, identity_keys: { tx_ac_licenses: licenses, tx_ac_license_holders: holders } }) as never;

  it("says nothing on the first import", () => {
    expect(marketChanges([], [row("a", ["1"], ["X"])], [])).toEqual([]);
  });

  it("says nothing when nothing changed, whatever the order", () => {
    expect(marketChanges([known("a", ["1", "2"], ["X", "Y"])], [row("a", ["2", "1"], ["Y", "X"])], [])).toEqual([]);
  });

  it("reports new, returning, lapsed, resized and re-staffed companies", () => {
    const before = [known("a", ["1"], ["X"]), known("b", ["2"], ["X"]), known("c", ["3"], ["X"]), known("d", [], [], false)];
    const now = [row("a", ["1", "9"], ["X"]), row("b", ["2"], ["Z"]), row("d", ["8"], ["W"]), row("e", ["7"], ["V"])];
    expect(marketChanges(before, now, ["c"])).toEqual([
      { company_id: "a", kind: "license.count_changed", data: { before: 1, after: 2 } },
      { company_id: "b", kind: "license.holders_changed", data: { before: ["X"], after: ["Z"] } },
      { company_id: "d", kind: "market.joined", data: { licenses: ["8"], returned: true } },
      { company_id: "e", kind: "market.joined", data: { licenses: ["7"], returned: false } },
      { company_id: "c", kind: "market.left", data: { licenses: ["3"] } },
    ]);
  });

  it("reports a license that moved to another company as a transfer", () => {
    expect(marketChanges([known("a", ["1"], ["X"])], [row("b", ["1", "2"], ["X"])], ["a"])[0]).toEqual({
      company_id: "b",
      kind: "license.transferred",
      data: { licenses: ["1"], from: [{ id: "a", name: "Co a" }] },
    });
  });
});

describe("unchanged responses", () => {
  it("answers 304 with no body when the client already has the data", async () => {
    const url = "http://localhost/api/x";
    const first = cachedJson(new NextRequest(url), { a: 1 });
    expect(await first.json()).toEqual({ a: 1 });
    const headers = { "if-none-match": first.headers.get("etag")! };
    const again = cachedJson(new NextRequest(url, { headers }), { a: 1 });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    expect(cachedJson(new NextRequest(url, { headers }), { a: 2 }).status).toBe(200);
  });
});
