import { TX_COUNTIES, type FranchiseRow, type LicenseRow } from "@/lib/market/texas";

const WORDS = ["ALPHA", "BRAVO", "CEDAR", "DELTA", "EAGLE", "FALCON", "GRANITE", "HARBOR", "IRON", "JASPER"];
const letters = (n: number) => [...String(n)].map((d) => "ABCDEFGHIJ"[Number(d)]).join("");

/** Synthetic licenses shaped like the state file: 1 in 4 is a person, about 4% of firms hold two licenses. */
export function syntheticLicenses(count: number): LicenseRow[] {
  const firms = Math.ceil(count * 0.96);
  return Array.from({ length: count }, (_, i) => {
    const g = i % firms;
    const person = `SMITH${letters(g)}, JOHN`;
    return {
      license_type: "A/C Contractor",
      license_number: String(100_000 + i),
      license_subtype: i % 3 ? "BE" : "AR",
      business_name: g % 4 ? `${WORDS[g % 10]} ${letters(g)} AIR CONDITIONING LLC` : person,
      business_county: TX_COUNTIES[g % TX_COUNTIES.length],
      owner_name: g % 4 ? `DOE${letters(i)}, JANE` : person,
    };
  });
}

/** A registry record for the same name and county as a license. */
export function registryFor(l: LicenseRow): FranchiseRow {
  return {
    taxpayer_number: `3${l.license_number}`,
    taxpayer_name: l.business_name!,
    taxpayer_city: "WACO",
    taxpayer_state: "TX",
    taxpayer_zip: "76701",
    taxpayer_county_code: String(TX_COUNTIES.indexOf(l.business_county!) + 1),
    taxpayer_organizational_type: "CL",
    sos_charter_date: "1998-03-04T00:00:00",
    right_to_transact_business_code: "A",
  };
}

/** A stand-in for fetch that answers the two data.texas.gov queries the import makes. */
export function portalFetch(licenses: LicenseRow[], registry: FranchiseRow[], latencyMs = 0): typeof fetch {
  const byName = new Map(registry.map((r) => [r.taxpayer_name, r]));
  return (async (input: string | URL) => {
    const p = new URL(String(input)).searchParams;
    if (latencyMs) await new Promise((r) => setTimeout(r, latencyMs));
    const offset = p.get("$offset");
    if (offset !== null) return Response.json(licenses.slice(Number(offset), Number(offset) + Number(p.get("$limit"))));
    const names = [...p.get("$where")!.matchAll(/, '([^)]*)'\)/g)].map((m) => m[1]);
    return Response.json(names.flatMap((n) => byName.get(n) ?? []));
  }) as typeof fetch;
}
