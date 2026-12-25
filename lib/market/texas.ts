/**
 * Texas public records, from the state's open-data portal (Socrata):
 *  - TDLR "All Licenses" (7358-krk7): every current license. A/C Contractor licenses name the
 *    license holder, the business, its county, the license class and expiry, but no address or
 *    phone number. Electrical Contractor licenses name only the business, with both.
 *  - Comptroller "Active Franchise Taxpayers" (9cir-efmm): incorporated businesses with address,
 *    charter date, entity type and (sometimes) NAICS code. County is a code: the county's
 *    position in the alphabetical list below (15 = Bexar, 101 = Harris).
 */
import { mapPool } from "../pool";
import type { Trade } from "./markets";
import type { LicenseRecord } from "./records";

const PORTAL = "https://data.texas.gov/resource";
export const TDLR_DATASET = "7358-krk7";
export const FRANCHISE_DATASET = "9cir-efmm";
/** Texas licenses plumbers through another board, and roofers not at all. */
export type TexasTrade = "hvac" | "electrical";
export const TDLR_SOURCE: Record<TexasTrade, string> = { hvac: "tx_tdlr_ac_contractor", electrical: "tx_tdlr_electrical_contractor" };
const LICENSE_TYPE: Record<TexasTrade, string> = { hvac: "A/C Contractor", electrical: "Electrical Contractor" };
export const FRANCHISE_SOURCE = "tx_comptroller_franchise";

/**
 * The 254 Texas counties in the Comptroller's order (alphabetical as spelled, so MCLENNAN sorts
 * after MAVERICK); county code N is entry N-1. Checked against live data: 15 Bexar, 101 Harris,
 * 105 Hays, 161 McLennan (Waco), 178 Nueces, 227 Travis, 246 Williamson.
 */
export const TX_COUNTIES = [
  "ANDERSON", "ANDREWS", "ANGELINA", "ARANSAS", "ARCHER", "ARMSTRONG", "ATASCOSA", "AUSTIN", "BAILEY", "BANDERA",
  "BASTROP", "BAYLOR", "BEE", "BELL", "BEXAR", "BLANCO", "BORDEN", "BOSQUE", "BOWIE", "BRAZORIA",
  "BRAZOS", "BREWSTER", "BRISCOE", "BROOKS", "BROWN", "BURLESON", "BURNET", "CALDWELL", "CALHOUN", "CALLAHAN",
  "CAMERON", "CAMP", "CARSON", "CASS", "CASTRO", "CHAMBERS", "CHEROKEE", "CHILDRESS", "CLAY", "COCHRAN",
  "COKE", "COLEMAN", "COLLIN", "COLLINGSWORTH", "COLORADO", "COMAL", "COMANCHE", "CONCHO", "COOKE", "CORYELL",
  "COTTLE", "CRANE", "CROCKETT", "CROSBY", "CULBERSON", "DALLAM", "DALLAS", "DAWSON", "DEAF SMITH", "DELTA",
  "DENTON", "DEWITT", "DICKENS", "DIMMIT", "DONLEY", "DUVAL", "EASTLAND", "ECTOR", "EDWARDS", "ELLIS",
  "EL PASO", "ERATH", "FALLS", "FANNIN", "FAYETTE", "FISHER", "FLOYD", "FOARD", "FORT BEND", "FRANKLIN",
  "FREESTONE", "FRIO", "GAINES", "GALVESTON", "GARZA", "GILLESPIE", "GLASSCOCK", "GOLIAD", "GONZALES", "GRAY",
  "GRAYSON", "GREGG", "GRIMES", "GUADALUPE", "HALE", "HALL", "HAMILTON", "HANSFORD", "HARDEMAN", "HARDIN",
  "HARRIS", "HARRISON", "HARTLEY", "HASKELL", "HAYS", "HEMPHILL", "HENDERSON", "HIDALGO", "HILL", "HOCKLEY",
  "HOOD", "HOPKINS", "HOUSTON", "HOWARD", "HUDSPETH", "HUNT", "HUTCHINSON", "IRION", "JACK", "JACKSON",
  "JASPER", "JEFF DAVIS", "JEFFERSON", "JIM HOGG", "JIM WELLS", "JOHNSON", "JONES", "KARNES", "KAUFMAN", "KENDALL",
  "KENEDY", "KENT", "KERR", "KIMBLE", "KING", "KINNEY", "KLEBERG", "KNOX", "LAMAR", "LAMB",
  "LAMPASAS", "LA SALLE", "LAVACA", "LEE", "LEON", "LIBERTY", "LIMESTONE", "LIPSCOMB", "LIVE OAK", "LLANO",
  "LOVING", "LUBBOCK", "LYNN", "MADISON", "MARION", "MARTIN", "MASON", "MATAGORDA", "MAVERICK", "MCCULLOCH",
  "MCLENNAN", "MCMULLEN", "MEDINA", "MENARD", "MIDLAND", "MILAM", "MILLS", "MITCHELL", "MONTAGUE", "MONTGOMERY",
  "MOORE", "MORRIS", "MOTLEY", "NACOGDOCHES", "NAVARRO", "NEWTON", "NOLAN", "NUECES", "OCHILTREE", "OLDHAM",
  "ORANGE", "PALO PINTO", "PANOLA", "PARKER", "PARMER", "PECOS", "POLK", "POTTER", "PRESIDIO", "RAINS",
  "RANDALL", "REAGAN", "REAL", "RED RIVER", "REEVES", "REFUGIO", "ROBERTS", "ROBERTSON", "ROCKWALL", "RUNNELS",
  "RUSK", "SABINE", "SAN AUGUSTINE", "SAN JACINTO", "SAN PATRICIO", "SAN SABA", "SCHLEICHER", "SCURRY", "SHACKELFORD", "SHELBY",
  "SHERMAN", "SMITH", "SOMERVELL", "STARR", "STEPHENS", "STERLING", "STONEWALL", "SUTTON", "SWISHER", "TARRANT",
  "TAYLOR", "TERRELL", "TERRY", "THROCKMORTON", "TITUS", "TOM GREEN", "TRAVIS", "TRINITY", "TYLER", "UPSHUR",
  "UPTON", "UVALDE", "VAL VERDE", "VAN ZANDT", "VICTORIA", "WALKER", "WALLER", "WARD", "WASHINGTON", "WEBB",
  "WHARTON", "WHEELER", "WICHITA", "WILBARGER", "WILLACY", "WILLIAMSON", "WILSON", "WINKLER", "WISE", "WOOD",
  "YOAKUM", "YOUNG", "ZAPATA", "ZAVALA",
];

export function countyFromCode(code: string | null | undefined): string | null {
  const n = Number(code);
  return Number.isInteger(n) && n >= 1 && n <= TX_COUNTIES.length ? TX_COUNTIES[n - 1] : null;
}

/** "MC LENNAN", "De Witt" and the like, folded to the list's spelling; null if not a Texas county. */
export function normalizeCounty(c: string | null | undefined): string | null {
  if (!c) return null;
  const k = c.toUpperCase().replace(/\s+/g, " ").trim();
  const squashed = k.replace(/\s/g, "");
  return TX_COUNTIES.find((x) => x === k || x.replace(/\s/g, "") === squashed) ?? null;
}

export interface LicenseRow {
  license_type: string;
  license_number: string;
  license_subtype?: string;
  business_name?: string;
  business_county?: string;
  owner_name?: string;
  license_expiration_date_mmddccyy?: string;
  mailing_address_county?: string;
  continuing_education_flag?: string;
  business_address_line1?: string;
  business_city_state_zip?: string;
  business_telephone?: string;
}

export interface FranchiseRow {
  taxpayer_number: string;
  taxpayer_name: string;
  taxpayer_address?: string;
  taxpayer_city?: string;
  taxpayer_state?: string;
  taxpayer_zip?: string;
  taxpayer_county_code?: string;
  taxpayer_organizational_type?: string;
  secretary_of_state_sos_or_coa_file_number?: string;
  sos_charter_date?: string;
  sos_status_code?: string;
  right_to_transact_business_code?: string;
  _621111?: string; // NAICS code (the portal's column name)
}

async function soql<T>(portal: string, dataset: string, params: Record<string, string>, timeoutMs = 120_000): Promise<T[]> {
  const url = new URL(`${portal}/${dataset}.json`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers: Record<string, string> = { accept: "application/json" };
  if (process.env.SOCRATA_APP_TOKEN) headers["X-App-Token"] = process.env.SOCRATA_APP_TOKEN;
  for (let attempt = 1; ; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: ctrl.signal });
      if (res.ok) return (await res.json()) as T[];
      if (attempt >= 3 || (res.status < 500 && res.status !== 429)) throw new Error(`${url.hostname} ${dataset} returned HTTP ${res.status}`);
    } catch (e) {
      if (attempt >= 3) throw e;
    } finally {
      clearTimeout(t);
    }
    await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
}

/** Every row a filter matches, 10,000 at a time. */
export async function soqlPages<T extends object>(portal: string, dataset: string, where: string, order: string, pageSize = 10_000): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await soql<T>(portal, dataset, { $where: where, $order: order, $limit: String(pageSize), $offset: String(offset) });
    out.push(...page.map(stripComputed));
    if (page.length < pageSize) return out;
  }
}

export const fetchTexas = (trade: TexasTrade) => soqlPages<LicenseRow>(PORTAL, TDLR_DATASET, `license_type='${LICENSE_TYPE[trade]}'`, "license_number");

export function texasRecord(r: LicenseRow): LicenseRecord {
  const text = (s: string | undefined) => s?.replace(/\s+/g, " ").trim() || null;
  const name = text(r.business_name) ?? text(r.owner_name);
  const owner = text(r.owner_name);
  // On an electrical license the "owner" is the firm itself.
  const firmHeld = r.license_type === "Electrical Contractor";
  const place = /^(.*?),? +([A-Z]{2}) +(\d{5})(?:-\d{4})?$/.exec(text(r.business_city_state_zip) ?? "");
  const d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.license_expiration_date_mmddccyy ?? "");
  return {
    id: r.license_number,
    name,
    holder: firmHeld ? null : owner,
    area: normalizeCounty(r.business_county ?? r.mailing_address_county),
    sole: !!name && looksLikePersonName(name, firmHeld ? undefined : (owner ?? undefined)),
    class: firmHeld ? null : licenseClass(r.license_subtype),
    expires: d ? `${d[3]}-${d[1]}-${d[2]}` : null,
    since: null,
    state: place?.[2] ?? "TX",
    city: place?.[1] ?? null,
    address: text(r.business_address_line1),
    zip: place?.[3] ?? null,
    phone: text(r.business_telephone),
    entity: null,
    raw: r,
  };
}

function stripComputed<T extends object>(r: T): T {
  return Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith(":@"))) as T;
}

function soqlString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * Franchise taxpayers whose name starts with any of the given names (uppercase). Batched OR
 * queries keep this to a few hundred requests for the whole market.
 */
export async function fetchFranchiseByNamePrefixes(names: string[], batch = 40, onBatch?: (done: number, total: number) => void): Promise<FranchiseRow[]> {
  const unique = [...new Set(names.map((n) => n.toUpperCase().trim()).filter((n) => n.length >= 3))];
  const chunks = Array.from({ length: Math.ceil(unique.length / batch) }, (_, i) => unique.slice(i * batch, (i + 1) * batch));
  let done = 0;
  // Four at a time: the portal's response time is the bottleneck, and its rate limits still hold.
  const pages = await mapPool(chunks, 4, async (chunk) => {
    const where = chunk.map((n) => `starts_with(taxpayer_name, ${soqlString(n)})`).join(" OR ");
    const rows = await soql<FranchiseRow>(PORTAL, FRANCHISE_DATASET, { $where: where, $limit: "5000" });
    done += chunk.length;
    onBatch?.(done, unique.length);
    return rows.map(stripComputed);
  });
  return pages.flat();
}

/** License classes: A = unlimited tonnage, B = up to 25 tons cooling / 1.5M BTU heating. */
export function licenseClass(subtype: string | undefined): "A" | "B" | null {
  const s = (subtype ?? "").toUpperCase();
  return s.startsWith("A") ? "A" : s.startsWith("B") ? "B" : null;
}

const LEGAL_SUFFIX = /\b(INC|LLC|LTD|CO|CORP|CORPORATION|COMPANY|LP|LLP|PLLC|PC)\.?$/;

/** "WOLF, JAMES R" style: the business name is the license holder's own name. */
export function looksLikePersonName(businessName: string, ownerName: string | undefined): boolean {
  const b = businessName.toUpperCase().replace(/\s+/g, " ").trim();
  const o = (ownerName ?? "").toUpperCase().replace(/\s+/g, " ").trim();
  if (o && b === o) return true;
  if (/^[A-Z'-]+, [A-Z'. -]+$/.test(b) && !LEGAL_SUFFIX.test(b)) return true;
  if (o) {
    const [last, first] = o.split(",").map((x) => x.trim());
    if (last && first && b === `${first} ${last}`) return true;
  }
  return false;
}

/** "WOLF, JAMES R" -> "James R Wolf"; business names -> Title Case with common acronyms kept. */
export function displayName(raw: string): string {
  const s = raw.replace(/\s+/g, " ").trim();
  const person = LEGAL_SUFFIX.test(s.toUpperCase()) ? null : /^([A-Z'-]+), ([A-Z'. -]+)$/.exec(s);
  const base = person ? `${person[2]} ${person[1]}` : s;
  const KEEP = new Set(["HVAC", "LLC", "LP", "LLP", "PLLC", "AC", "A/C", "USA", "TX", "DFW", "II", "III", "IV", "HVACR"]);
  return base
    .split(" ")
    .map((w) => (KEEP.has(w.toUpperCase()) ? w.toUpperCase() : w.length <= 1 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}
