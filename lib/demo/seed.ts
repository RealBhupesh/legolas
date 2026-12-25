import { randomBytes } from "node:crypto";
import { getDb, insertMany, newId, type Db } from "../db";
import { addContact, addNote, addShortlist, updateShortlist } from "../db/deals";
import { createList } from "../lists";
import { refreshSignals } from "../market/signals";
import { pppEstimate } from "../market/size";
import type { PppLoan } from "../market/ppp";
import { draftMessage } from "../outreach";
import { normalizeName } from "../text";
import { hashPassword } from "../users";
import { setWeekly, storeDigest } from "../weekly";
import { DEMO_USER, demoMode } from "./mode";
import { seedRun } from "./run";

/** Fill an empty database with sample data. A database with any account or company in it is left alone. */
export async function prepareDemo(): Promise<void> {
  const db = await getDb();
  const used = await db.query(`SELECT 1 FROM users UNION ALL (SELECT 1 FROM companies LIMIT 1) LIMIT 1`);
  if (!used.rows.length) await seedDemo(db);
}

const FIRST = ["Maple", "Copper", "Juniper", "Bluebonnet", "Mesquite", "Sable", "Harrow", "Lantern", "Pecan", "Quarry", "Willow", "Saddle", "Orchard", "Beacon", "Cinder", "Foxglove"];
const LAST = ["Ridge", "Hollow", "Creek", "Field", "Bend", "Point", "Grove", "Valley", "Crossing", "Meadow", "Bluff", "Spring", "Canyon", "Landing", "Prairie"];
const KIND = ["Air Conditioning LLC", "Heating & Air Inc", "Mechanical LLC", "Climate Services LLC"];
const SURNAME = ["Fennimore", "Oxendale", "Marwick", "Tolliver", "Brandvold", "Quillen", "Asherton", "Pennock", "Varga", "Lindqvist", "Okoro", "Delacroix"];
const GIVEN = ["Dana", "Robin", "Casey", "Morgan", "Avery", "Jordan", "Riley", "Quinn", "Rowan", "Skyler"];
const PLACES = [["Houston", "HARRIS"], ["Dallas", "DALLAS"], ["Austin", "TRAVIS"], ["San Antonio", "BEXAR"], ["Fort Worth", "TARRANT"], ["Waco", "MCLENNAN"], ["Lubbock", "LUBBOCK"], ["Tyler", "SMITH"]];

/** The same numbers every time, so screenshots and tests don't move. */
function dice(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (s * 48271) % 2147483647;
    return s % n;
  };
}

export async function seedDemo(db: Db, now = new Date()): Promise<void> {
  // Nobody can sign in with a password: it is random and not kept.
  await db.query(`INSERT INTO users (id, email, name, role, password_hash) VALUES ($1,'demo@example.com','Demo',$2,$3)`, [
    DEMO_USER,
    demoMode() === "open" ? "admin" : "member",
    await hashPassword(randomBytes(24).toString("hex")),
  ]);
  const roll = dice(7);
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const firms = Array.from({ length: 240 }, (_, i) => {
    const family = i % 7 === 0;
    const holder = [SURNAME[roll(SURNAME.length)], GIVEN[roll(GIVEN.length)]];
    const base = family ? `${holder[0]} ${KIND[i % 4]}` : `${FIRST[i % 16]} ${LAST[(i * 7 + Math.floor(i / 16)) % 15]} ${KIND[(i >> 2) % 4]}`;
    const [city, county] = PLACES[roll(PLACES.length)];
    // Older firms got their licenses earlier, so they have lower numbers.
    const age = 1 + roll(40);
    const number = 90_000 - age * 2_000 + roll(1_500);
    return {
      id: `c_demo${String(i).padStart(3, "0")}`,
      name: base,
      city,
      county,
      zip: String(75_000 + roll(4_000)),
      address: `${100 + roll(9_000)} Example Street`,
      formed: day(-Math.round(age * 365.25) - roll(300)),
      licenses: Array.from({ length: roll(9) === 0 ? 2 + roll(3) : 1 }, (_, k) => `${number + k}`),
      holder: `${holder[0]}, ${holder[1]}`.toUpperCase(),
      jobs: roll(5) < 2 ? 4 + roll(12) * (1 + roll(6)) : 0,
      expires: day(30 + roll(330)),
    };
  });
  await insertMany(
    db,
    "companies",
    { id: "text", display_name: "text", name_norm: "text", hq_state: "text", county: "text", hq_city: "text", address: "text", zip: "text", formed_on: "date", entity_type: "text", identity_keys: "jsonb", market_key: "text" },
    firms.map((f) => ({
      id: f.id, display_name: f.name, name_norm: normalizeName(f.name), hq_state: "TX", county: f.county, hq_city: f.city, address: f.address, zip: f.zip, formed_on: f.formed,
      entity_type: f.name.endsWith("LLC") ? "CL" : "CT", identity_keys: { sole_proprietor: false }, market_key: `demo|${f.id}`,
    })),
  );
  await insertMany(
    db,
    "market_members",
    { market: "text", company_id: "text", licenses: "jsonb", holders: "jsonb", classes: "jsonb", license_count: "int", expires_on: "date", name: "text", started_on: "date" },
    firms.map((f) => ({ market: "tx-hvac", company_id: f.id, licenses: f.licenses, holders: [f.holder], classes: ["A"], license_count: f.licenses.length, expires_on: f.expires, name: f.name, started_on: f.formed })),
  );
  const estimates = firms.flatMap((f, i) => {
    if (!f.jobs) return [];
    const amount = String(Math.round((f.jobs * (52_000 + roll(16_000)) * 2.5) / 12));
    const loan = {
      LoanNumber: `DEMO-${1000 + i}`, DateApproved: "04/14/2020", ProcessingMethod: "PPP", BorrowerName: f.name.toUpperCase(), BorrowerAddress: f.address, BorrowerCity: f.city, BorrowerState: "TX", BorrowerZip: f.zip,
      InitialApprovalAmount: amount, CurrentApprovalAmount: amount, JobsReported: String(f.jobs), NAICSCode: "238220", BusinessType: "Corporation",
    } as PppLoan;
    const e = pppEstimate(f.id, [loan])!;
    return [{ ...e, detail: { ...e.detail, caution: "Worked out from a made-up loan record, to show how estimates are explained." } }];
  });
  await insertMany(
    db,
    "size_estimates",
    { company_id: "text", method: "text", confidence: "text", revenue_low: "float8", revenue_high: "float8", payroll: "float8", employees: "int", basis_year: "int", detail: "jsonb" },
    estimates,
  );
  // The first pass is the starting point; the changes that follow are this week's news.
  await refreshSignals(db, now);
  const aged = firms.filter((f) => f.formed < day(-22 * 365) && f.jobs).slice(0, 6);
  const at = new Date(now.getTime() - 2 * 86_400_000).toISOString();
  await insertMany(
    db,
    "company_events",
    { id: "text", company_id: "text", kind: "text", detected_at: "timestamptz", data: "jsonb", verification_status: "text" },
    aged.map((f, i) => ({
      id: newId("ev_"), company_id: f.id, detected_at: at, verification_status: "public_record",
      ...(i % 3 === 2
        ? { kind: "license.count_changed", data: { market: "tx-hvac", before: f.licenses.length + 1, after: f.licenses.length } }
        : { kind: "license.holders_changed", data: { market: "tx-hvac", before: ["EXAMPLE, PARENT"], after: [f.holder] } }),
    })),
  );
  await refreshSignals(db, now);

  for (const [i, f] of aged.slice(0, 5).entries()) {
    await addShortlist(db, f.id);
    await updateShortlist(db, f.id, {
      stage: (["contacted", "researching", "in_talks", "new", "passed"] as const)[i],
      owner_id: i < 3 ? DEMO_USER : null,
      ...[{ next_step: "Call back about the owner's plans", due_on: day(-1) }, { next_step: "Read their website", due_on: day(3) }, { next_step: "Send the letter of intent", due_on: day(6) }][i],
    });
  }
  await addContact(db, aged[0].id, DEMO_USER, { name: "Robin Example", title: "Owner", email: "robin@example.com", phone: "2545550100" });
  await addNote(db, aged[0].id, DEMO_USER, "Spoke briefly. Open to a conversation in the new year.");
  await db.query(
    `INSERT INTO outreach (id, company_id, user_id, channel, to_name, subject, body, sent_at, outcome, outcome_at) VALUES ($1,$2,$3,'email','Robin Example',$4,$5,$6,'replied',$7)`,
    [newId("o_"), aged[0].id, DEMO_USER, ...Object.values(draftMessage({ company: aged[0].name, city: aged[0].city, formed_on: aged[0].formed, markets: [{ market: "tx-hvac", since: null }], contact: "Robin Example", sender: "Demo" })), at, now.toISOString()],
  );
  await createList(db, DEMO_USER, "Broker list", [
    ...firms.slice(20, 24).map((f) => ({ name: f.name, city: f.city, state: "TX" })),
    { name: "Thistledown Refrigeration LLC", website: "https://thistledown.example", city: "Hico", state: "TX" },
  ]);
  await seedRun(db, DEMO_USER);
  await storeDigest(db, now.toISOString(), null, now);
  // The weekly refresh reads real license records, which would replace the sample companies.
  await setWeekly(db, false, now);
}
