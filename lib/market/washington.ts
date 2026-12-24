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
}

const HVAC = "(upper(specialtycode1desc) like '%HVAC%' OR upper(specialtycode2desc) like '%HVAC%')";
const OTHER_ELECTRICAL = "'PUMP & IRRIGATION','SIGN','APPLIANCE REPAIR','Domestic Pump','DOORS & GATES SPECIALTY','EQUIPMENT REPAIR'";
export const WA_WHERE: Record<Trade, string> = {
  hvac: `contractorlicensestatus='ACTIVE' AND ${HVAC}`,
  // Null specialties are kept: the state leaves the field empty on some full licenses.
  electrical: `contractorlicensestatus='ACTIVE' AND contractorlicensetypecode='EC' AND (specialtycode1desc IS NULL OR (upper(specialtycode1desc) not like '%HVAC%' AND specialtycode1desc not in (${OTHER_ELECTRICAL}))) AND (specialtycode2desc IS NULL OR upper(specialtycode2desc) not like '%HVAC%')`,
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
    since: day(r.licenseeffectivedate),
    state,
    city,
    address: text(r.address1),
    zip: text(r.zip)?.slice(0, 10) ?? null,
    phone: text(r.phonenumber),
    entity: text(r.businesstypecodedesc),
    raw: r,
  };
}

export const fetchWashington = (trade: Trade) => soqlPages<WashingtonRow>(PORTAL, WA_DATASET, WA_WHERE[trade], "contractorlicensenumber");
