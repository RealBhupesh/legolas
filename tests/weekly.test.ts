import { createServer } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { latestExpiry } from "@/lib/market/import";
import { refreshSignals, saleSignals, type SignalInput } from "@/lib/market/signals";
import { texasRecord } from "@/lib/market/texas";
import { marketCompanies } from "@/lib/market/view";
import { buildContent, channels, deliverDigest, emailMessage, scheduleWeekly, sendEmail, setWeekly, slackText, storeDigest, weeklySlot, type WeeklyContent } from "@/lib/weekly";
import { memoryDb } from "./fixtures/db";

const NOW = new Date("2026-06-10T12:00:00Z"); // a Wednesday
const SLOT = "2026-06-08T13:00:00.000Z";
const firm = (o: Partial<SignalInput> = {}): SignalInput => ({
  name_norm: "hopper air", sole_proprietor: false, formed_on: null, licenses: ["90000"], holders: ["DOE, JANE"], expires_on: "2027-01-01", ownership: null, events: [], ...o,
});
const cut = { p5: 5000, p10: 10_000, place: "Texas" };
const keys = (o: Partial<SignalInput>) => saleSignals(firm(o), cut, NOW).signals.map((s) => s.key).sort();

describe("sale signals", () => {
  it("finds a long-tenured family firm strong, and shows points that add up", () => {
    const r = saleSignals(firm({ formed_on: "1990-01-01", licenses: ["1656", "80000"], holders: ["HOPPER, GARY"] }), cut, NOW);
    expect(r.tier).toBe("strong");
    expect(r.signals.map((s) => s.key)).toEqual(["age", "tenure", "family_name", "one_holder"]);
    expect(r.score).toBe(r.signals.reduce((n, s) => n + s.points, 0));
  });
  it("gives an ordinary young firm nothing: one license holder alone is not a sign", () => {
    expect(saleSignals(firm(), cut, NOW)).toEqual({ score: 0, tier: null, signals: [], caution: null });
  });
  it("matches a surname as a whole word and not for people trading under their own name", () => {
    expect(keys({ holders: ["HOPP, GARY"] })).toEqual([]);
    expect(keys({ holders: ["HOPPER, GARY"], sole_proprietor: true })).toEqual([]);
  });
  it("uses the oldest license as a minimum age where no charter is known, and names the state", () => {
    const r = saleSignals(firm({ licensed_since: "1996-02-01", licenses: ["12"] }), { ...cut, place: "Washington" }, NOW);
    expect(r.signals.map((x) => x.text).join("; ")).toMatch(/at least 30 years \(licensed from 1996\).*in Washington/);
  });
  it("counts a lapsed license after 30 days, and warns after a year", () => {
    expect(keys({ expires_on: "2026-05-20" })).toEqual([]);
    expect(keys({ expires_on: "2026-04-01" })).toEqual(["lapsed"]);
    expect(saleSignals(firm({ formed_on: "1970-01-01", licenses: ["12"], expires_on: "2025-01-01" }), cut, NOW)).toMatchObject({ tier: null, caution: expect.stringContaining("may have closed") });
  });
  it("counts a new holder for a year, and never a gain in licenses", () => {
    const ev = (kind: string, detected_at: string, data = {}) => ({ events: [{ kind, detected_at, data }] });
    expect(keys(ev("license.holders_changed", "2026-05-01T00:00:00Z"))).toEqual(["holder_change"]);
    expect(keys(ev("license.holders_changed", "2025-05-01T00:00:00Z"))).toEqual([]);
    expect(keys(ev("license.count_changed", "2026-05-01T00:00:00Z", { before: 1, after: 2 }))).toEqual([]);
    expect(keys(ev("license.count_changed", "2026-05-01T00:00:00Z", { before: 3, after: 2 }))).toEqual(["fewer_licenses"]);
  });
  it("holds back companies that already have an owner or were just taken over", () => {
    const old = { formed_on: "1970-01-01", licenses: ["12"] };
    expect(saleSignals(firm({ ...old, ownership: "pe_backed" }), cut, NOW)).toMatchObject({ tier: null, caution: "Already owned by a private equity firm" });
    expect(saleSignals(firm({ ...old, events: [{ kind: "license.transferred", detected_at: "2026-05-01T00:00:00Z", data: {} }] }), cut, NOW).tier).toBeNull();
  });
  it("holds back churches, schools and public bodies, by whole words", () => {
    const old = { formed_on: "1970-01-01", licenses: ["12"] };
    for (const name_norm of ["champion forest baptist church", "alamo community college district", "katy isd", "city of waco"])
      expect(saleSignals(firm({ ...old, name_norm }), cut, NOW).tier).toBeNull();
    for (const name_norm of ["churchill air", "university heating cooling"])
      expect(saleSignals(firm({ ...old, name_norm }), cut, NOW).tier).toBe("strong");
  });
  it("reads the last day any license is valid, and nothing when one date is missing", () => {
    const l = (d?: string) => texasRecord({ license_type: "A/C Contractor", license_number: "1", license_expiration_date_mmddccyy: d });
    expect(latestExpiry([l("04/01/2026"), l("01/15/2027")])).toBe("2027-01-15");
    expect(latestExpiry([l("04/01/2026"), l()])).toBeNull();
  });
});

let db: Db;
async function company(id: string, o: { formed?: string; license?: string; holder?: string } = {}) {
  await db.query(`INSERT INTO companies (id, display_name, name_norm, county, formed_on) VALUES ($1,$2,$3,'HARRIS',$4)`, [id, `${id} & Sons <Air>`, `${id} sons air`, o.formed ?? null]);
  await db.query(`INSERT INTO market_members (market, company_id, licenses, holders, license_count) VALUES ('tx-hvac',$1,$2,$3,1)`, [id, JSON.stringify([o.license ?? "90000"]), JSON.stringify([o.holder ?? "DOE, JANE"])]);
}
const event = (id: string, company_id: string, kind: string, data: object, at: string) =>
  db.query(`INSERT INTO company_events (id, company_id, kind, data, detected_at) VALUES ($1,$2,$3,$4,$5)`, [id, company_id, kind, JSON.stringify(data), at]);
const jobs = async () => (await db.query<{ kind: string; payload: { slot?: string } }>(`SELECT kind, payload FROM jobs ORDER BY created_at`)).rows;

describe("with a database", () => {
  beforeEach(async () => {
    db = await memoryDb();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("ranks and filters the Market by signals, with cautioned companies last", async () => {
    await company("hopper", { formed: "1980-01-01", holder: "HOPPER, G" });
    await company("young");
    await company("bought", { formed: "1960-01-01", holder: "BOUGHT, G" });
    await event("e1", "bought", "license.transferred", { licenses: [], from: [] }, new Date().toISOString());
    expect(await refreshSignals(db)).toEqual({ strong: 1, some: 0 });
    const ids = async (f: object) => (await marketCompanies(db, f)).companies.map((c) => c.id);
    expect(await ids({ sort: "signals" })).toEqual(["hopper", "bought", "young"]);
    expect(await ids({ signals: "some" })).toEqual(["hopper"]);
    expect((await marketCompanies(db, { signals: "strong" })).total).toBe(1);
  });

  it("does not report the first pass as news, and reports a company that becomes strong later", async () => {
    await company("hopper", { formed: "1980-01-01", holder: "HOPPER, G" });
    await company("late", { formed: "1980-01-01" });
    await refreshSignals(db, new Date("2026-06-01T00:00:00Z"));
    const week = () => buildContent(db, new Date("2026-06-03T13:00:00Z"), NOW);
    expect((await week()).leads).toEqual([]);
    await event("e1", "late", "license.holders_changed", { before: ["A, B"], after: ["C, D"] }, "2026-06-09T00:00:00Z");
    await refreshSignals(db, new Date("2026-06-09T01:00:00Z"));
    expect(await week()).toMatchObject({ leads_total: 1, leads: [{ id: "late" }], pipeline: [], market: { holders: 1 } });
    // In the pipeline it is a change there instead; a passed company is left out.
    await db.query(`INSERT INTO shortlist (company_id) VALUES ('late')`);
    expect(await week()).toMatchObject({ leads: [], pipeline: [{ id: "late", changes: ["License holder changed from B A to D C", "Now shows strong sale signals"] }] });
    await db.query(`UPDATE shortlist SET stage='passed'`);
    expect((await week()).pipeline).toEqual([]);
  });

  it("queues one refresh a week, whatever became of it", async () => {
    await scheduleWeekly(db, NOW);
    expect(await jobs()).toEqual([]); // no market yet
    await company("a", { formed: "1980-01-01" });
    await refreshSignals(db);
    await scheduleWeekly(db, new Date("2026-06-03T12:00:00Z")); // first seen midweek: that week is skipped
    expect(await jobs()).toEqual([]);
    await Promise.all([scheduleWeekly(db, NOW), scheduleWeekly(db, NOW)]);
    await db.query(`UPDATE jobs SET status='failed'`);
    await scheduleWeekly(db, NOW);
    expect(await jobs()).toMatchObject([{ kind: "market.weekly_refresh", payload: { slot: SLOT } }]);
    await setWeekly(db, false, NOW);
    await scheduleWeekly(db, new Date("2026-06-17T12:00:00Z"));
    expect(await jobs()).toHaveLength(1);
  });

  it("sends each person one copy, and a retry reaches only those who were missed", async () => {
    await company("late", { formed: "1980-01-01", license: "90001" });
    await db.query(`INSERT INTO shortlist (company_id) VALUES ('late')`);
    await event("e1", "late", "license.count_changed", { before: 3, after: 2 }, "2026-06-09T00:00:00Z");
    const d = await storeDigest(db, SLOT, null, NOW);
    expect((await storeDigest(db, SLOT, null, new Date("2026-06-11T00:00:00Z"))).id).toBe(d.id);
    const ch = { slack: "https://hooks.example/secret-token", email: null, appUrl: null, problems: [] };
    const post = vi.fn(async () => new Response("no", { status: 500 }));
    vi.stubGlobal("fetch", post);
    const failed = await deliverDigest(db, d, ch).catch((e: Error) => e.message);
    expect(failed).toBe("Slack refused the message (HTTP 500).");
    post.mockImplementation(async () => new Response("ok"));
    expect(await deliverDigest(db, d, ch)).toBe(1);
    expect(await deliverDigest(db, d, ch)).toBe(0);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("stays silent when nothing happened", async () => {
    const d = await storeDigest(db, SLOT, null, NOW);
    const post = vi.fn();
    vi.stubGlobal("fetch", post);
    expect(await deliverDigest(db, d, { slack: "https://x.example", email: null, appUrl: null, problems: [] })).toBe(0);
    expect(post).not.toHaveBeenCalled();
  });
});

describe("weekly text and delivery", () => {
  const content: WeeklyContent = {
    pipeline: [{ id: "c1", name: "<!channel> A&B | Air", stage: "contacted", changes: ["Went from 3 to 2 licenses"] }],
    leads: [], leads_total: 0, market: { joined: 0, left: 0, transferred: 0, holders: 0 }, records_from: "2026-06-01T00:00:00Z", refresh_error: "HTTP 503",
  };
  it("starts each week on Monday at 13:00 UTC", () => {
    expect(weeklySlot(NOW).toISOString()).toBe(SLOT);
    expect(weeklySlot(new Date("2026-06-08T12:59:00Z")).toISOString()).toBe("2026-06-01T13:00:00.000Z");
    expect(weeklySlot(new Date("2026-06-14T23:00:00Z")).toISOString()).toBe(SLOT);
  });
  it("escapes company names, so one can't ping a channel or add markup", () => {
    const s = slackText(content, "https://app.example");
    expect(s).toContain("<https://app.example/companies/c1|&lt;!channel&gt; A&amp;B / Air>");
    expect(s).toContain("refresh failed");
    const m = emailMessage(content, null);
    expect(m.html).toContain("&lt;!channel&gt; A&amp;B");
    expect(m.html).not.toContain("<!channel>");
    expect(m.text).toContain("<!channel> A&B | Air (Contacted)");
  });
  it("explains bad settings without repeating them", () => {
    const c = channels({ SLACK_WEBHOOK_URL: "http://hooks.example/secret", SMTP_URL: "smtp://u:hunter2@mail.example", APP_URL: "https://app.example/" });
    expect(c).toMatchObject({ slack: null, email: null, appUrl: "https://app.example" });
    expect(c.problems).toHaveLength(2);
    expect(c.problems.join()).not.toMatch(/secret|hunter2/);
  });
  it("delivers over SMTP", async () => {
    let got = "";
    const server = createServer((s) => {
      let body = false;
      s.write("220 test\r\n");
      s.on("data", (b) => {
        got += b;
        if (body) return void (/\r\n\.\r\n$/.test(got) && ((body = false), s.write("250 ok\r\n")));
        const cmd = String(b).slice(0, 4).toUpperCase();
        body = cmd === "DATA";
        s.write(body ? "354 go\r\n" : cmd === "QUIT" ? "221 bye\r\n" : "250 ok\r\n");
      });
    });
    const port = await new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as { port: number }).port)));
    try {
      await sendEmail({ url: `smtp://127.0.0.1:${port}`, from: "Team <deals@example.com>" }, "ann@example.com", emailMessage(content, "https://app.example"));
    } finally {
      server.close();
    }
    expect(got).toContain("RCPT TO:<ann@example.com>");
    expect(got).toMatch(/Subject: Legolas: 1 pipeline company changed/);
    const refused = await sendEmail({ url: "smtp://u:hunter2@127.0.0.1:1", from: "a@example.com" }, "b@example.com", emailMessage(content, null)).catch((e: Error) => e.message);
    expect(refused).toMatch(/^The mail server did not accept an email/);
    expect(refused).not.toContain("hunter2");
  });
});
