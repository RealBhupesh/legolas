import { areaName, DEFAULT_MARKET, isMarket, marketDef } from "./markets";
import type { MarketFilters } from "./view";

// Client-safe: the Market page, the home page and the server all read filters the same way.

/** Read Market filters from query parameters, the same way the Market page sends them. */
export function marketFiltersFromParams(p: URLSearchParams): MarketFilters {
  const market = p.get("market");
  const website = p.get("website");
  const kind = p.get("kind");
  const size = p.get("size");
  const signals = p.get("signals");
  const sort = p.get("sort");
  const millions = (k: string) => (Number(p.get(k)) > 0 ? Number(p.get(k)) * 1e6 : null);
  return {
    market: isMarket(market) ? market : DEFAULT_MARKET,
    q: p.get("q")?.slice(0, 100) ?? "",
    county: p.get("county")?.slice(0, 40) ?? "",
    website: website === "yes" || website === "no" ? website : "",
    kind: kind === "business" || kind === "sole" ? kind : "",
    formedBefore: Number(p.get("formed_before")) || null,
    revenueMin: millions("revenue_min"),
    revenueMax: millions("revenue_max"),
    sizeBasis: size === "ppp" || size === "any" ? size : "",
    signals: signals === "strong" || signals === "some" ? signals : "",
    sort: sort === "size" || sort === "signals" ? sort : "licenses",
    page: Number(p.get("page")) || 1,
  };
}

const money = (v: number) => `$${v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : `${Math.round(v / 1e3)}k`}`;

/** Plain-words summary of a filter, shown on the run and in its log. */
export function describeFilters(f: MarketFilters): string {
  const def = marketDef(f.market ?? DEFAULT_MARKET);
  const parts: string[] = [];
  if (f.kind === "business") parts.push("trading under a business name");
  if (f.kind === "sole") parts.push("trading under the holder's own name");
  if (f.county) parts.push(`in ${areaName(def, f.county)}`);
  if (f.q) parts.push(`name contains "${f.q}"`);
  if (f.website === "yes") parts.push("with a confirmed website");
  if (f.website === "no") parts.push("with no website found yet");
  if (f.formedBefore) parts.push(`${def.state === "TX" ? "formed" : "licensed"} before ${f.formedBefore}`);
  if (f.revenueMin && f.revenueMax) parts.push(`estimated revenue overlapping ${money(f.revenueMin)}–${money(f.revenueMax)}`);
  else if (f.revenueMin) parts.push(`estimated revenue reaching ${money(f.revenueMin)} or more`);
  else if (f.revenueMax) parts.push(`estimated revenue starting at ${money(f.revenueMax)} or less`);
  if (f.sizeBasis === "ppp") parts.push("sized from their own PPP loan");
  if (f.signals) parts.push(f.signals === "strong" ? "with strong sale signals" : "with sale signals");
  const order = f.sort === "size" ? "largest estimate first" : f.sort === "signals" ? "strongest sale signals first" : "most licenses first";
  return `${def.title}${parts.length ? ` ${parts.join(", ")}` : ""} (${order})`;
}
