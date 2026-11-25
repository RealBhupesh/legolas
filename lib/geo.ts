export const US_STATES: Record<string, string> = {
  AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california", CO: "colorado",
  CT: "connecticut", DE: "delaware", DC: "district of columbia", FL: "florida", GA: "georgia",
  HI: "hawaii", ID: "idaho", IL: "illinois", IN: "indiana", IA: "iowa", KS: "kansas",
  KY: "kentucky", LA: "louisiana", ME: "maine", MD: "maryland", MA: "massachusetts",
  MI: "michigan", MN: "minnesota", MS: "mississippi", MO: "missouri", MT: "montana",
  NE: "nebraska", NV: "nevada", NH: "new hampshire", NJ: "new jersey", NM: "new mexico",
  NY: "new york", NC: "north carolina", ND: "north dakota", OH: "ohio", OK: "oklahoma",
  OR: "oregon", PA: "pennsylvania", RI: "rhode island", SC: "south carolina", SD: "south dakota",
  TN: "tennessee", TX: "texas", UT: "utah", VT: "vermont", VA: "virginia", WA: "washington",
  WV: "west virginia", WI: "wisconsin", WY: "wyoming",
};

/** US Census regions, used when a thesis names a region instead of states. */
export const US_REGIONS: Record<string, string[]> = {
  midwest: ["IL", "IN", "IA", "KS", "MI", "MN", "MO", "NE", "ND", "OH", "SD", "WI"],
  northeast: ["CT", "ME", "MA", "NH", "RI", "VT", "NJ", "NY", "PA"],
  "new england": ["CT", "ME", "MA", "NH", "RI", "VT"],
  south: ["DE", "FL", "GA", "MD", "NC", "SC", "VA", "DC", "WV", "AL", "KY", "MS", "TN", "AR", "LA", "OK", "TX"],
  southeast: ["FL", "GA", "NC", "SC", "VA", "AL", "MS", "TN", "KY"],
  southwest: ["AZ", "NM", "TX", "OK"],
  west: ["AZ", "CO", "ID", "MT", "NV", "NM", "UT", "WY", "AK", "CA", "HI", "OR", "WA"],
  "pacific northwest": ["OR", "WA", "ID"],
  "mid-atlantic": ["NY", "NJ", "PA", "DE", "MD", "DC"],
};

/** Expand a region phrase into state codes. */
export function statesForRegion(text: string): string[] {
  const t = text.toLowerCase();
  const out = new Set<string>();
  for (const [region, states] of Object.entries(US_REGIONS)) {
    if (new RegExp(`\\b${region}\\b`).test(t)) states.forEach((s) => out.add(s));
  }
  return [...out];
}

/** Pull a US state code out of an address or "City, ST" string. */
export function stateFromText(text: string): string | null {
  if (!text) return null;
  const upper = text.toUpperCase();
  const m = upper.match(/,\s*([A-Z]{2})\b(?:\s+\d{5}(?:-\d{4})?)?/) ?? upper.match(/\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/);
  if (m && US_STATES[m[1]]) return m[1];
  const lower = text.toLowerCase();
  // Longest names first so "west virginia" wins over "virginia".
  const byLength = Object.entries(US_STATES).sort((a, b) => b[1].length - a[1].length);
  for (const [code, name] of byLength) {
    if (new RegExp(`\\b${name}\\b`).test(lower)) return code;
  }
  if (US_STATES[upper.trim()]) return upper.trim();
  return null;
}

export function normalizeStateCode(s: string): string | null {
  const t = s.trim();
  if (US_STATES[t.toUpperCase()]) return t.toUpperCase();
  return stateFromText(t);
}
