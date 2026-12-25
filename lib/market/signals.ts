import { insertMany, type Db } from "../db";
import { isMarket, marketDef, type MarketId } from "./markets";

/**
 * Sale signals: public-record signs that an owner may be open to a sale, most of them signs of a
 * long-tenured owner. Each one is a plain observation with its reason, and none of them says a
 * company is for sale. The weights are our judgment. On 31 firms that
 * were really sold they did little better than chance (npm run bench:signals), though firms that
 * change hands do tend to be older (npm run bench:handovers).
 */
export type SignalTier = "strong" | "some";
export interface Signal {
  key: string;
  points: number;
  text: string;
}
export interface SignalInput {
  name_norm: string;
  sole_proprietor: boolean;
  formed_on: string | null;
  /** First day of the oldest current license, where the state publishes it. */
  licensed_since?: string | null;
  licenses: string[];
  holders: string[];
  /** Latest expiry among the company's licenses. */
  expires_on: string | null;
  /** Verified ownership type from the newest run that found one. */
  ownership: string | null;
  events: Array<{ kind: string; detected_at: string; data: Record<string, unknown> }>;
}
export interface SignalResult {
  score: number;
  tier: SignalTier | null;
  signals: Signal[];
  /** Why the signals should not be acted on, for example the company was already bought. */
  caution: string | null;
}
/** License numbers at or below these are the lowest 5% and 10% among companies' first licenses. */
export interface LicenseCutoffs {
  p5: number;
  p10: number;
  /** State name, for the reason text. */
  place: string;
}

export const STRONG = 45;
export const SOME = 25;
const DAY = 86_400_000;
const EVENT_WINDOW_DAYS = 365;
const OWNED: Record<string, string> = {
  pe_backed: "a private equity firm",
  vc_backed: "venture investors",
  subsidiary: "a parent company",
  public: "public shareholders",
  employee_owned: "its employees",
};

/** License holders that nobody can buy. Matched on whole words of the normalized name. */
const NOT_A_BUSINESS =
  / (church|ministr(y|ies)|diocese|isd|cisd|school district|independent school|university|school of|public schools|city of|county of|college|authority|hospital district|river authority|municipal utility|department of) /;
const TRADE_WORD = / (air|heat|heating|cooling|conditioning|refrigeration|mechanical|electric|electrical|electrician|electricians|hvac|ac|plumbing|plumber|plumbers|rooter|roofing|roofs|roof|service|services) /;

const monthYear = (d: Date) => d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const surname = (holder: string) => holder.split(",")[0].toLowerCase().replace(/[^a-z ]/g, "").trim();
const capital = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

export function saleSignals(c: SignalInput, cut: LicenseCutoffs, now = new Date()): SignalResult {
  const signals: Signal[] = [];
  const add = (key: string, points: number, text: string) => signals.push({ key, points, text });
  const recent = c.events.filter((e) => now.getTime() - new Date(e.detected_at).getTime() < EVENT_WINDOW_DAYS * DAY);
  const last = (kind: string) => recent.filter((e) => e.kind === kind).sort((a, b) => b.detected_at.localeCompare(a.detected_at))[0];

  // The earlier of the two: a firm can be older than its charter, or than its oldest current license.
  const start = [c.formed_on, c.licensed_since].filter((x): x is string => !!x).sort()[0] ?? null;
  const formed = start ? new Date(`${start}T00:00:00Z`) : null;
  const years = formed ? Math.floor((now.getTime() - formed.getTime()) / (365.25 * DAY)) : 0;
  if (formed && years >= 15) add("age", years >= 30 ? 30 : years >= 20 ? 20 : 10, `In business for ${start === c.formed_on ? "" : "at least "}${years} years (${start === c.formed_on ? "state charter" : "licensed"} from ${formed.getUTCFullYear()})`);

  const lowest = Math.min(...c.licenses.map(Number).filter((n) => n > 0));
  if (lowest <= cut.p10) {
    const [points, share] = lowest <= cut.p5 ? [25, 5] : [15, 10];
    add("tenure", points, `License ${lowest} is among the lowest-numbered ${share}% in ${cut.place}, a sign of a long-licensed holder`);
  }
  if (!c.sole_proprietor) {
    const words = ` ${c.name_norm} `;
    const named = c.holders.map(surname).find((s) => s.length >= 4 && words.includes(` ${s} `));
    if (named) add("family_name", 10, `Carries its license holder's surname (${capital(named)}), often a founder or family firm`);
  }
  // On its own this is true of almost every firm, so it only counts beside a long tenure.
  if (c.holders.length === 1 && signals.some((s) => s.key === "age" || s.key === "tenure"))
    add("one_holder", 10, "Its license depends on one long-standing person");

  const handover = last("license.holders_changed");
  if (handover) add("holder_change", 20, `Its license holder changed, first seen ${monthYear(new Date(handover.detected_at))}`);
  const count = last("license.count_changed");
  if (count && Number(count.data.after) < Number(count.data.before)) add("fewer_licenses", 10, `Went from ${count.data.before} licenses to ${count.data.after}`);

  const expired = c.expires_on ? new Date(`${c.expires_on}T00:00:00Z`) : null;
  const lapsedDays = expired ? (now.getTime() - expired.getTime()) / DAY : 0;
  if (expired && lapsedDays > 30 && lapsedDays <= 365) add("lapsed", 15, `Its license expired in ${monthYear(expired)} and has not been renewed`);

  if (c.ownership === "independent") add("independent", 10, "Its own pages say it is independently owned");

  const transfer = last("license.transferred");
  const caution =
    c.ownership && OWNED[c.ownership]
      ? `Already owned by ${OWNED[c.ownership]}`
      : NOT_A_BUSINESS.test(` ${c.name_norm} `) && !TRADE_WORD.test(` ${c.name_norm} `)
        ? "Looks like a church, school or public body, which can't be bought"
        : transfer
          ? "Took over another company's license in the last year, so it may have just been bought or renamed"
          : expired && lapsedDays > 365
            ? `Every license expired by ${monthYear(expired)}, so it may have closed`
            : null;

  const score = Math.min(100, signals.reduce((n, s) => n + s.points, 0));
  return { score, tier: caution ? null : score >= STRONG ? "strong" : score >= SOME ? "some" : null, signals: signals.sort((a, b) => b.points - a.points), caution };
}

/** Recompute every company's signals. Cheap enough to run after each import and each run step. */
export async function refreshSignals(db: Db, now = new Date()): Promise<{ strong: number; some: number }> {
  const [rows, events, owners, before] = await Promise.all([
    db.query<Omit<SignalInput, "events" | "ownership"> & { id: string; market: string }>(
      `SELECT c.id, m.market, c.name_norm, c.sole_proprietor, c.formed_on::text AS formed_on, m.licensed_since::text AS licensed_since,
              m.expires_on::text AS expires_on, m.licenses, m.holders
       FROM companies c JOIN market_members m ON m.company_id = c.id AND m.active`,
    ),
    db.query<{ company_id: string; kind: string; detected_at: string | Date; data: Record<string, unknown> }>(
      `SELECT company_id, kind, detected_at, data FROM company_events WHERE kind LIKE 'license.%' AND detected_at > $1::timestamptz - interval '365 days'`,
      [now.toISOString()],
    ),
    db.query<{ company_id: string; ownership_type: string }>(
      `SELECT DISTINCT ON (f.company_id) f.company_id, f.ownership_type FROM facts f JOIN runs r ON r.id = f.run_id
       WHERE f.field = 'ownership' AND f.verification_status = 'source_states' AND f.ownership_type <> 'unknown'
       ORDER BY f.company_id, r.created_at DESC`,
    ),
    db.query<{ value: string[] }>(
      // Markets whose first pass is done. Before there were several, any stored signal meant Texas HVAC.
      `SELECT COALESCE((SELECT value FROM app_state WHERE key='signals:markets'),
                       CASE WHEN EXISTS (SELECT 1 FROM sale_signals) THEN '["tx-hvac"]'::jsonb ELSE '[]'::jsonb END) AS value`,
    ),
  ]);
  const byCompany = new Map<string, SignalInput["events"]>();
  for (const e of events.rows)
    byCompany.set(e.company_id, [...(byCompany.get(e.company_id) ?? []), { kind: e.kind, detected_at: new Date(e.detected_at).toISOString(), data: e.data }]);
  const ownership = new Map(owners.rows.map((o) => [o.company_id, o.ownership_type]));
  const numbers = (licenses: string[]) => Math.min(...licenses.map(Number).filter((n) => n > 0));
  const markets = [...new Set(rows.rows.map((r) => r.market))].filter(isMarket);
  const cuts = new Map<string, LicenseCutoffs>();
  for (const market of markets) {
    const lowest = rows.rows.filter((r) => r.market === market).map((r) => numbers(r.licenses)).filter(Number.isFinite).sort((a, b) => a - b);
    // Too few licenses to call any of them old.
    const at = (p: number) => (lowest.length < 200 ? 0 : lowest[Math.floor(lowest.length * p)]);
    cuts.set(market, { p5: at(0.05), p10: at(0.1), place: marketDef(market).place });
  }
  const companies = new Map<string, typeof rows.rows>();
  for (const r of rows.rows) if (cuts.has(r.market)) companies.set(r.id, [...(companies.get(r.id) ?? []), r]);
  // The first pass over a market is a starting point, not news: weekly updates list only tiers reached after it.
  const seen = new Set(before.rows[0].value);
  const stamp = now.toISOString();
  const epoch = new Date(0).toISOString();
  const out = [...companies]
    .map(([id, places]) => {
      // A firm licensed in two trades: its best-ranked license number, everyone who holds one, and the last to expire.
      const ranked = [...places].sort((a, b) => numbers(a.licenses) / (cuts.get(a.market)!.p10 || 1) - numbers(b.licenses) / (cuts.get(b.market)!.p10 || 1));
      const first = ranked[0];
      const input: SignalInput = {
        ...first,
        holders: [...new Set(places.flatMap((p) => p.holders))],
        expires_on: places.some((p) => !p.expires_on) ? null : places.map((p) => p.expires_on!).sort().at(-1)!,
        licensed_since: places.map((p) => p.licensed_since).filter((x): x is string => !!x).sort()[0] ?? null,
        events: byCompany.get(id) ?? [],
        ownership: ownership.get(id) ?? null,
      };
      return { company_id: id, since: places.some((p) => !seen.has(p.market)) ? epoch : stamp, ...saleSignals(input, cuts.get(first.market)!, now) };
    })
    .filter((r) => r.signals.length || r.caution);
  await insertMany(
    db,
    "sale_signals",
    { company_id: "text", score: "int", tier: "text", signals: "jsonb", caution: "text", tier_since: "timestamptz", computed_at: "timestamptz" },
    out.map(({ since, ...r }) => ({ ...r, tier_since: since, computed_at: stamp })),
    `ON CONFLICT (company_id) DO UPDATE SET score=EXCLUDED.score, signals=EXCLUDED.signals, caution=EXCLUDED.caution, computed_at=EXCLUDED.computed_at,
       tier_since=CASE WHEN sale_signals.tier IS NOT DISTINCT FROM EXCLUDED.tier THEN sale_signals.tier_since ELSE EXCLUDED.tier_since END, tier=EXCLUDED.tier`,
  );
  await db.query(`DELETE FROM sale_signals WHERE computed_at < $1::timestamptz`, [stamp]);
  const done: MarketId[] = [...new Set([...seen].filter(isMarket).concat(markets))];
  await db.query(`INSERT INTO app_state (key, value) VALUES ('signals:markets', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(done)]);
  await db.exec("ANALYZE sale_signals");
  return { strong: out.filter((r) => r.tier === "strong").length, some: out.filter((r) => r.tier === "some").length };
}
