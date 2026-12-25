import { soqlPages } from "../lib/market/texas";
import { WA_DATASET } from "../lib/market/washington";

/**
 * Were contractors older than their peers when they changed hands?
 *   npm run bench:handovers       # free: reads Washington's full contractor file (~160,000 rows)
 * Washington keeps ended registrations. When one ends and another legal entity, run by a different person,
 * registers the same business name with the same phone or in the same city, the business probably changed
 * hands. Each such firm is compared, as it stood that day, with every other firm registered then.
 */
const SINCE = "2021-01-01"; // The file drops most registrations that expired before 2020.
const DAY = 86_400_000;

interface Row {
  businessname?: string;
  contractorlicensetypecode?: string;
  city?: string;
  phonenumber?: string;
  licenseeffectivedate?: string;
  licenseexpirationdate?: string;
  specialtycode1desc?: string;
  specialtycode2desc?: string;
  ubi?: string;
  primaryprincipalname?: string;
  contractorlicensestatus?: string;
}
const SUFFIX = new Set("inc llc l lc co corp company corporation incorporated ltd the and pllc dba of".split(" "));
const core = (s = "") => s.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9 ]+/g, " ").split(/ +/).filter((w) => w && !SUFFIX.has(w)).join(" ");
const names = (s = "") => s.toLowerCase().replace(/[^a-z ]+/g, " ").split(/ +/).filter((w) => w.length >= 3);
const time = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);

/** Two spellings of one name: "Skylaruk" and "Sklyaruk", or the same first five letters. */
function close(a: string, b: string): boolean {
  if (a.slice(0, 5) === b.slice(0, 5)) return true;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + +(a[i - 1] !== b[j - 1]));
      diagonal = above;
    }
  }
  return row[b.length] <= Math.max(a.length, b.length) * 0.3;
}

const rows = (await soqlPages<Row>("https://data.wa.gov/resource", WA_DATASET, "ubi IS NOT NULL AND licenseeffectivedate IS NOT NULL AND primaryprincipalname IS NOT NULL", "contractorlicensenumber", 50_000)).map((r) => ({
  ubi: r.ubi!,
  core: core(r.businessname),
  phone: (r.phonenumber ?? "").replace(/\D/g, ""),
  city: (r.city ?? "").toUpperCase(),
  person: names(r.primaryprincipalname),
  type: r.contractorlicensetypecode ?? "",
  active: r.contractorlicensestatus === "ACTIVE",
  start: time(r.licenseeffectivedate!),
  end: r.licenseexpirationdate ? time(r.licenseexpirationdate) : null,
  ours: ["EC", "PC"].includes(r.contractorlicensetypecode ?? "") || /ROOF|HVAC|HEAT|AIR COND/i.test(`${r.specialtycode1desc} ${r.specialtycode2desc}`),
}));
type Firm = (typeof rows)[number];
const first = new Map<string, number>();
for (const r of rows) first.set(r.ubi, Math.min(first.get(r.ubi) ?? Infinity, r.start));

const groups = new Map<string, Firm[]>();
const put = (key: string, r: Firm) => groups.set(key, [...(groups.get(key) ?? []), r]);
for (const r of rows) {
  if (!r.core) continue;
  if (r.phone.length === 10) put(`${r.core}|${r.phone}`, r);
  if (r.core.includes(" ") && r.city) put(`${r.core}|${r.city}`, r);
}
const sold = new Map<string, { firm: Firm; on: number }>();
for (const g of groups.values()) {
  g.sort((a, b) => a.start - b.start);
  g.forEach((next, i) => {
    const old = g.slice(0, i).filter((o) => o.ubi !== next.ubi).at(-1);
    const on = first.get(next.ubi)!;
    if (!old || old.active || sold.has(old.ubi) || on < time(SINCE)) return;
    if (on - old.start < 365 * DAY || !old.end || old.end < on - 365 * DAY) return;
    if (!old.person.length || !next.person.length || old.person.some((a) => next.person.some((b) => close(a, b)))) return;
    sold.set(old.ubi, { firm: old, on });
  });
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (x: number) => `${(100 * x).toFixed(0)}%`;
for (const [label, wanted] of [["All contractors", () => true], ["Electrical, plumbing, HVAC and roofing", (f: Firm) => f.ours]] as const) {
  const pool = rows.filter((r) => wanted(r) && r.end && !sold.has(r.ubi));
  const wins: number[] = [];
  const old: number[] = [];
  const peers: number[] = [];
  for (const { firm, on } of sold.values()) {
    if (!wanted(firm)) continue;
    const age = (f: Firm) => (on - first.get(f.ubi)!) / (365.25 * DAY);
    const others = pool.filter((r) => r.type === firm.type && r.start <= on - 365 * DAY && r.end! >= on).map(age);
    if (others.length < 30) continue;
    const mine = age(firm);
    wins.push(mean(others.map((x) => (mine > x ? 1 : mine === x ? 0.5 : 0))));
    old.push(+(mine >= 15));
    peers.push(mean(others.map((x) => +(x >= 15))));
  }
  const error = Math.sqrt(mean(wins.map((w) => (w - mean(wins)) ** 2)) / (wins.length - 1));
  console.log(`${label}: ${wins.length} changed hands since ${SINCE.slice(0, 4)}`);
  console.log(`  older than another firm of its kind ${pct(mean(wins))} of the time (95% range ${pct(mean(wins) - 1.96 * error)} to ${pct(mean(wins) + 1.96 * error)}; 50% is chance)`);
  console.log(`  15 years or older: ${pct(mean(old))}, against ${pct(mean(peers))} of the others`);
}
