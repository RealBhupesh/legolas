import { normalizeName } from "../text";
import type { Trade } from "./markets";
import type { LicenseRecord } from "./records";
import { looksLikePersonName, soqlPages } from "./texas";

/**
 * Two files from data.oregon.gov. The Building Codes Division (vhbr-cuaq) says which firms may do the
 * trade. The Construction Contractors Board (g77e-6bhs) adds a phone number, the date a firm first
 * registered and the person responsible for it, where exactly one registration has the same name and zip.
 */
export const OR_DATASET = "vhbr-cuaq";
export const OR_SOURCE = "or_bcd_contractor";
const CCB_DATASET = "g77e-6bhs";
const PORTAL = "https://data.oregon.gov/resource";
/** Oregon licenses no roofers: they are ordinary registered contractors. */
const LICENSE_TYPES: Partial<Record<Trade, string[]>> = {
  hvac: ["LHR-Ltd Maint Contractor HVAC/R"],
  electrical: ["C-Electrical Contractor"],
  plumbing: ["PB-Plumbing Contractor", "BP-Plumbing/Boiler", "PM-Plumbing/Ltd Maint Spec-LMS"],
};

export interface OregonLicense {
  licnbr: string;
  full_name: string;
  dba?: string;
  addr1?: string;
  city?: string;
  state?: string;
  zipcode?: string;
  expiration_date?: string;
}
export interface OregonRegistration {
  license_number: string;
  full_name: string;
  zip_code?: string;
  phone_number?: string;
  orig_regis_date?: string;
  rmi_name?: string;
}
export type OregonRow = OregonLicense & { ccb?: OregonRegistration };

const text = (s: string | undefined) => s?.replace(/\s+/g, " ").trim() || null;
const day = (s: string | undefined) => {
  const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s ?? "");
  return d ? `${d[3]}-${d[1].padStart(2, "0")}-${d[2].padStart(2, "0")}` : null;
};
/** "PAT LEE REED JR" -> "REED, PAT LEE", the form the other states use. */
function lastFirst(name: string | null): string | null {
  const words = name?.toUpperCase().replace(/[.,]/g, "").replace(/ (JR|SR|II|III|IV)$/, "").split(" ") ?? [];
  return words.length < 2 ? (words[0] ?? null) : `${words.at(-1)}, ${words.slice(0, -1).join(" ")}`;
}

/** Bond and insurance dates are left out: they change often and would look like news. */
const pick = ({ license_number, full_name, zip_code, phone_number, orig_regis_date, rmi_name }: OregonRegistration): OregonRegistration => ({
  license_number, full_name, zip_code, phone_number, orig_regis_date, rmi_name,
});

/** Add each firm's registration. A name with two registrations in one zip is left without. */
export function withRegistrations(licenses: OregonLicense[], registrations: OregonRegistration[]): OregonRow[] {
  const key = (name: string, zip?: string) => `${normalizeName(name)}|${(zip ?? "").slice(0, 5)}`;
  const byFirm = new Map<string, OregonRegistration[]>();
  // A registration is listed once for each of its endorsements.
  for (const r of new Map(registrations.map((r) => [r.license_number, r])).values()) byFirm.set(key(r.full_name, r.zip_code), [...(byFirm.get(key(r.full_name, r.zip_code)) ?? []), r]);
  return licenses.map((l) => {
    const same = l.zipcode ? (byFirm.get(key(l.full_name, l.zipcode)) ?? []) : [];
    return same.length === 1 ? { ...l, ccb: pick(same[0]) } : l;
  });
}

export function oregonRecord(r: OregonRow): LicenseRecord {
  const name = text(r.full_name);
  const holder = lastFirst(text(r.ccb?.rmi_name));
  const city = text(r.city);
  return {
    id: r.licnbr,
    name,
    holder,
    area: city ? city.toUpperCase() : null,
    sole: !!name && looksLikePersonName(name, holder ?? undefined),
    class: null,
    expires: day(r.expiration_date),
    since: day(r.ccb?.orig_regis_date),
    state: text(r.state)?.toUpperCase() ?? "OR",
    city,
    address: text(r.addr1),
    zip: text(r.zipcode)?.slice(0, 10) ?? null,
    phone: text(r.ccb?.phone_number),
    entity: null,
    raw: r,
  };
}

export async function fetchOregon(trade: Trade): Promise<OregonRow[]> {
  const types = LICENSE_TYPES[trade];
  if (!types) throw new Error(`Oregon has no ${trade} license`);
  const [licenses, registrations] = await Promise.all([
    soqlPages<OregonLicense>(PORTAL, OR_DATASET, `lic_status='Active' AND lictype in (${types.map((t) => `'${t}'`).join(",")})`, "licnbr"),
    soqlPages<OregonRegistration>(PORTAL, CCB_DATASET, "license_number IS NOT NULL", "license_number", 50_000),
  ]);
  return withRegistrations(licenses, registrations);
}
