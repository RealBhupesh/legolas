import { looksLikePersonName, soqlPages } from "./texas";
import type { LicenseRecord } from "./records";
import type { Trade } from "./markets";

/**
 * Washington Labor & Industries' public contractor list (data.wa.gov, m8qx-ubtq), updated daily.
 * It names the firm, its principal, address, phone and the date the license took effect.
 */
export const WA_DATASET = "m8qx-ubtq";
export const WA_SOURCE = "wa_lni_contractor";
const PORTAL = "https://data.wa.gov/resource";

export interface WashingtonRow {
  businessname: string;
  contractorlicensenumber: string;
  contractorlicensetypecode: string;
  address1?: string;
  city?: string;
  state?: string;
  zip?: string;
  phonenumber?: string;
  licenseeffectivedate?: string;
  licenseexpirationdate?: string;
  businesstypecodedesc?: string;
  specialtycode1desc?: string;
  specialtycode2desc?: string;
  primaryprincipalname?: string;
  /** The state's number for the legal entity, the same on every registration it holds. */
  ubi?: string;
  first_registered?: string;
}

const HVAC = "(upper(specialtycode1desc) like '%HVAC%' OR upper(specialtycode2desc) like '%HVAC%')";
const OTHER_ELECTRICAL = "'PUMP & IRRIGATION','SIGN','APPLIANCE REPAIR','Domestic Pump','DOORS & GATES SPECIALTY','EQUIPMENT REPAIR'";
const ROOFING = "(upper(specialtycode1desc) like 'ROOF%' OR upper(specialtycode2desc) like 'ROOF%')";
export const WA_WHERE: Record<Trade, string> = {
  hvac: `contractorlicensestatus='ACTIVE' AND ${HVAC}`,
  // Null specialties are kept: the state leaves the field empty on some full licenses.
  electrical: `contractorlicensestatus='ACTIVE' AND contractorlicensetypecode='EC' AND (specialtycode1desc IS NULL OR (upper(specialtycode1desc) not like '%HVAC%' AND specialtycode1desc not in (${OTHER_ELECTRICAL}))) AND (specialtycode2desc IS NULL OR upper(specialtycode2desc) not like '%HVAC%')`,
  plumbing: `contractorlicensestatus='ACTIVE' AND contractorlicensetypecode='PC' AND (specialtycode1desc IS NULL OR upper(specialtycode1desc) in ('JOURNEY LEVEL','RESIDENTIAL','RESIDENTIAL SERVICE'))`,
  roofing: `contractorlicensestatus='ACTIVE' AND ${ROOFING}`,
};

export function washingtonRecord(r: WashingtonRow): LicenseRecord {
  const text = (s: string | undefined) => s?.replace(/\s+/g, " ").trim() || null;
  const day = (s: string | undefined) => (/^\d{4}-\d{2}-\d{2}/.test(s ?? "") ? s!.slice(0, 10) : null);
  const name = text(r.businessname);
  const holder = text(r.primaryprincipalname)?.toUpperCase() ?? null;
  const state = text(r.state)?.toUpperCase() ?? "WA";
  const city = text(r.city);
  return {
    id: r.contractorlicensenumber,
    name,
    holder,
    area: city ? city.toUpperCase() : null,
    sole: !!name && looksLikePersonName(name, holder ?? undefined),
    class: null,
    expires: day(r.licenseexpirationdate),
    since: day(r.first_registered) ?? day(r.licenseeffectivedate),
    state,
    city,
    address: text(r.address1),
    zip: text(r.zip)?.slice(0, 10) ?? null,
    phone: text(r.phonenumber),
    entity: text(r.businesstypecodedesc),
    raw: r,
  };
}

/**
 * The plumbing contractor license only began in 2021, so its date says nothing about a firm's age.
 * Each firm gets the date of the first registration of any kind held by the same legal entity.
 */
export function withFirstRegistration(rows: WashingtonRow[], all: Array<Pick<WashingtonRow, "ubi" | "licenseeffectivedate">>): WashingtonRow[] {
  const first = new Map<string, string>();
  for (const { ubi, licenseeffectivedate: date } of all) if (ubi && date && !(first.get(ubi)! <= date)) first.set(ubi, date);
  return rows.map((r) => {
    const date = r.ubi && !/^0*$/.test(r.ubi) ? first.get(r.ubi) : undefined;
    return date && date < (r.licenseeffectivedate ?? "9") ? { ...r, first_registered: date } : r;
  });
}

export async function fetchWashington(trade: Trade): Promise<WashingtonRow[]> {
  const rows = await soqlPages<WashingtonRow>(PORTAL, WA_DATASET, WA_WHERE[trade], "contractorlicensenumber");
  if (trade !== "plumbing") return rows;
  const ids = [...new Set(rows.map((r) => r.ubi).filter((u): u is string => /^\d{9}$/.test(u ?? "") && !/^0*$/.test(u!)))];
  const all: WashingtonRow[] = [];
  for (let i = 0; i < ids.length; i += 200)
    all.push(...(await soqlPages<WashingtonRow>(PORTAL, WA_DATASET, `ubi in (${ids.slice(i, i + 200).map((u) => `'${u}'`).join(",")})`, "contractorlicensenumber")));
  return withFirstRegistration(rows, all);
}
