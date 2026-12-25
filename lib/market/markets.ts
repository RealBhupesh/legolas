/** The markets that can be loaded whole from public license records. Client-safe. */
export type Trade = "hvac" | "electrical" | "plumbing" | "roofing";
/** `naics`: the industry code its loans are filed under. HVAC and plumbing share one. */
export const TRADES: Record<Trade, { label: string; search: string; naics: string }> = {
  hvac: { label: "HVAC", search: "HVAC", naics: "23822" },
  electrical: { label: "Electrical", search: "electrician", naics: "23821" },
  plumbing: { label: "Plumbing", search: "plumber", naics: "23822" },
  roofing: { label: "Roofing", search: "roofing", naics: "23816" },
};
export interface MarketDef {
  title: string;
  short: string;
  state: "TX" | "WA" | "OR";
  place: string;
  trade: Trade;
  /** What tells two firms with the same name apart, and what the location filter lists. */
  area: "county" | "city";
  records: string;
  /** What this list leaves out, in one or two sentences. */
  limits: string;
}

export const MARKETS = {
  "tx-hvac": {
    title: "Texas HVAC contractors",
    short: "Texas HVAC",
    state: "TX",
    place: "Texas",
    trade: "hvac",
    area: "county",
    records: "Texas air conditioning and refrigeration contractor licenses",
    limits: "The state publishes no phone numbers or addresses with these licenses. Addresses come from the franchise tax registry where a firm could be matched.",
  },
  "tx-electrical": {
    title: "Texas electrical contractors",
    short: "Texas electrical",
    state: "TX",
    place: "Texas",
    trade: "electrical",
    area: "county",
    records: "Texas electrical contractor licenses",
    limits: "These licenses are held by the firm, so no person is named.",
  },
  "wa-hvac": {
    title: "Washington HVAC contractors",
    short: "Washington HVAC",
    state: "WA",
    place: "Washington",
    trade: "hvac",
    area: "city",
    records: "Washington contractor registrations with an HVAC specialty",
    limits: "Only firms registered with an HVAC specialty are listed. Firms doing HVAC work under a general registration are missing, so the real market is larger.",
  },
  "wa-electrical": {
    title: "Washington electrical contractors",
    short: "Washington electrical",
    state: "WA",
    place: "Washington",
    trade: "electrical",
    area: "city",
    records: "Washington electrical contractor licenses",
    limits: "Licenses limited to HVAC, pumps, signs, appliances or doors are left out.",
  },
  "or-hvac": {
    title: "Oregon HVAC contractors",
    short: "Oregon HVAC",
    state: "OR",
    place: "Oregon",
    trade: "hvac",
    area: "city",
    records: "Oregon HVAC and refrigeration maintenance contractor licenses",
    limits: "Only firms licensed to do electrical maintenance on HVAC equipment are listed. Oregon has no general HVAC license, so the real market is larger.",
  },
  "or-electrical": {
    title: "Oregon electrical contractors",
    short: "Oregon electrical",
    state: "OR",
    place: "Oregon",
    trade: "electrical",
    area: "city",
    records: "Oregon electrical contractor licenses",
    limits: "Phone, start date and responsible person come from the state's contractor registry, where a firm could be matched by name and zip code.",
  },
  "wa-plumbing": {
    title: "Washington plumbing contractors",
    short: "Washington plumbing",
    state: "WA",
    place: "Washington",
    trade: "plumbing",
    area: "city",
    records: "Washington plumbing contractor licenses",
    limits: "Licenses limited to pumps, irrigation or backflow testing are left out.",
  },
  "wa-roofing": {
    title: "Washington roofing contractors",
    short: "Washington roofing",
    state: "WA",
    place: "Washington",
    trade: "roofing",
    area: "city",
    records: "Washington contractor registrations with a roofing specialty",
    limits: "Only firms registered with a roofing specialty are listed. Firms roofing under a general registration are missing, so the real market is larger.",
  },
  "or-plumbing": {
    title: "Oregon plumbing contractors",
    short: "Oregon plumbing",
    state: "OR",
    place: "Oregon",
    trade: "plumbing",
    area: "city",
    records: "Oregon plumbing contractor licenses",
    limits: "Some firms here do other work too, such as excavation. Phone, start date and responsible person come from the state's contractor registry, where a firm could be matched by name and zip code.",
  },
} as const satisfies Record<string, MarketDef>;

export type MarketId = keyof typeof MARKETS;
export const MARKET_IDS = Object.keys(MARKETS) as MarketId[];
export const DEFAULT_MARKET: MarketId = "tx-hvac";
export const isMarket = (x: unknown): x is MarketId => typeof x === "string" && Object.hasOwn(MARKETS, x);
export const marketDef = (id: MarketId): MarketDef => MARKETS[id];

/** "Harris County" where firms are filed by county, "Spokane" where they are filed by city. */
export function areaName(def: Pick<MarketDef, "area">, area: string): string {
  const t = area.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  return def.area === "county" ? `${t} County` : t;
}
