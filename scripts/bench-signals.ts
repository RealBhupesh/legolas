import { readFileSync } from "node:fs";
import { getDb } from "../lib/db";

/**
 * Do the sale signals rank firms that were really sold above the rest?
 *   npm run bench:signals
 * Compares the firms in benchmark/sold.json with every other firm on the same lists. Import the
 * markets first, and with the embedded database stop the web server.
 */
type Sold = { name: string; state: string; place: string; sold: string | null; source: string };
type Firm = { id: string; name: string; state: string; city: string | null; county: string | null; market: string; score: number; tier: string | null; caution: string | null; keys: string[] };

const sold = JSON.parse(readFileSync(new URL("../benchmark/sold.json", import.meta.url), "utf8")) as Sold[];
const db = await getDb();
// People trading under their own name are hidden in the Market too, and buyers rarely look for them.
const firms = (
  await db.query<Firm>(
    `SELECT DISTINCT ON (c.id) c.id, c.display_name AS name, c.hq_state AS state, c.hq_city AS city, c.county, m.market, COALESCE(s.score, 0) AS score, s.tier, s.caution,
            ARRAY(SELECT jsonb_array_elements(COALESCE(s.signals, '[]'::jsonb))->>'key') AS keys
     FROM market_members m JOIN companies c ON c.id = m.company_id LEFT JOIN sale_signals s ON s.company_id = c.id
     WHERE m.active AND NOT c.sole_proprietor ORDER BY c.id, m.market`,
  )
).rows;
const same = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase();
const found: Firm[] = [];
for (const s of sold) {
  const hits = firms.filter((f) => same(f.name, s.name) && f.state === s.state && (same(f.city, s.place) || same(f.county, s.place)));
  if (hits.length === 1) found.push(hits[0]);
  else console.log(`${hits.length ? "more than one match" : "not on a list"}: ${s.name}`);
}
if (!found.length) {
  console.log("None of the sold firms are in this database. Import the markets first.");
  process.exit(1);
}
const ids = new Set(found.map((f) => f.id));
const rest = Map.groupBy(firms.filter((f) => !ids.has(f.id)), (f) => f.market);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (x: number) => `${(100 * x).toFixed(0)}%`;
/** The share among other firms, weighted to the lists the sold firms are on. */
const others = (test: (f: Firm) => boolean) => mean(found.map((f) => mean(rest.get(f.market)!.map((o) => +test(o)))));
const row = (label: string, test: (f: Firm) => boolean) =>
  console.log(`${label.padEnd(24)} ${`${found.filter(test).length} (${pct(mean(found.map((f) => +test(f))))})`.padEnd(12)} ${pct(others(test))}`);

console.log(`${"".padEnd(24)} ${`sold (${found.length})`.padEnd(12)} others`);
row("strong", (f) => f.tier === "strong");
row("some or strong", (f) => f.tier !== null);
for (const key of [...new Set(found.flatMap((f) => f.keys))].sort()) row(`  ${key}`, (f) => f.keys.includes(key));
// How often a sold firm outscores another firm from its list. Ties count half, so 50% is chance.
const wins = found.map((f) => mean(rest.get(f.market)!.map((o) => (f.score > o.score ? 1 : f.score === o.score ? 0.5 : 0))));
const error = Math.sqrt(mean(wins.map((w) => (w - mean(wins)) ** 2)) / (wins.length - 1));
console.log(`\nA sold firm outscores another firm on its list ${pct(mean(wins))} of the time (95% range ${pct(mean(wins) - 1.96 * error)} to ${pct(mean(wins) + 1.96 * error)}; 50% is chance).`);
process.exit(0);
