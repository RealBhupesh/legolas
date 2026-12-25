import type { CallContext } from "../ai/client";
import { sanitizePageText } from "../ai/stages";
import { newId, type Db } from "../db";
import { savePage } from "../db/repo";
import { identityDomain, registrableDomain } from "../domains";
import { normalizeForMatch, normalizeName, normalizePhone, siteNamesCompany, textNamesCompany } from "../text";
import { fetchPage, ROBOTS_ERROR } from "../web/fetch";
import { tavilyExtract, tavilySearch } from "../web/tavily";
import { COMMON_NAME_WORDS } from "./import";
import { DEFAULT_MARKET, marketDef, TRADES, type MarketId, type Trade } from "./markets";

/**
 * Find a market company's own website. One search per company, then the code fetches up to
 * three candidate homepages. A page that prints the company's own license or phone number, as the
 * state has it, is the company's. A Texas page that prints only somebody else's license number is not.
 * With no such number, a page is accepted only when all of these hold on the stored text:
 *  1. it names the company (the full name as a phrase, or its two main name words plus one of
 *     them in the domain),
 *  2. it is about the market's trade,
 *  3. it points to the market's state, or the company's county or city.
 * Otherwise the company stays without a website. A wrong website is worse than none: every
 * later fact would be read from the wrong business.
 */
const TRADE_WORDS: Record<Trade, RegExp> = {
  hvac: /\b(hvac|air condition\w*|a\/c|heating|cooling|furnace|heat pump|refrigeration|ductwork|ac repair|mechanical contractor)\b/i,
  electrical: /\b(electrician\w*|electrical|electric (service|repair|contractor)s?|rewir\w+|panel upgrades?|lighting install\w*|ev chargers?|generators?)\b/i,
  plumbing: /\b(plumb(er|ers|ing)|water heaters?|drain cleaning|sewer|re-?pip(e|ing)|rooter|septic)\b/i,
  roofing: /\b(roof(s|er|ers|ing)?|re-?roof\w*|shingles?|gutters?)\b/i,
};

export interface WebsiteDecision {
  url: string | null;
  basis: string;
  tried: Array<{ url: string; reason: string }>;
  query: string;
}

export interface SiteCompany {
  display_name: string;
  county: string | null;
  hq_city: string | null;
  phone?: string | null;
  licenses?: string[];
}

/** License numbers of the market's trade printed on a page. Texas contractors must show theirs in advertising. */
const TX_LICENSE: Partial<Record<Trade, RegExp>> = {
  hvac: /\bTACL[A-Z]{1,2}\s*[-#:]?\s*0*(\d{3,8})(?!\d)/gi,
  electrical: /\b(?:TECL|TDLR|EC)\s*(?:lic(?:ense)?\.?)?\s*[-#:]*\s*0*(\d{4,6})(?!\d)/gi,
};

/** What a page's own numbers say about whose it is. Decisive when present, and independent of the name. */
export function numbersOnPage(text: string, company: SiteCompany, market: MarketId): "license" | "phone" | "other license" | null {
  const { state, trade } = marketDef(market);
  const licenses = company.licenses ?? [];
  const printed = state === "TX" && TX_LICENSE[trade] ? [...text.matchAll(TX_LICENSE[trade])].map((m) => m[1]) : [];
  if (state === "TX" ? licenses.some((l) => printed.includes(l.replace(/^0+/, ""))) : licenses.some((l) => l.length >= 10 && text.toUpperCase().includes(l.toUpperCase()))) return "license";
  const phone = normalizePhone(company.phone ?? "");
  if (phone && new RegExp(`(?<!\\d)${phone.slice(0, 3)}\\D{0,3}${phone.slice(3, 6)}\\D{0,3}${phone.slice(6)}(?!\\d)`).test(text)) return "phone";
  // Washington firms hold several registrations, so another number there proves nothing.
  return printed.length && licenses.length ? "other license" : null;
}

/** Another company on record whose own phone or license number is on the page. Tells near-identical names apart. */
export async function otherOwner(db: Db, text: string, companyId: string): Promise<string | null> {
  const phones = [...text.matchAll(/(?<!\d)\(?(\d{3})\)?[\s.-]{0,3}(\d{3})[\s.-]{0,3}(\d{4})(?!\d)/g)].map((m) => m[1] + m[2] + m[3]);
  const licenses = [...text.matchAll(/(?<![A-Z0-9*])[A-Z][A-Z&*'-]{3,9}[A-Z0-9*]{4,7}(?![A-Z0-9*])/g)].map((m) => m[0]).filter((l) => l.length === 12);
  if (!phones.length && !licenses.length) return null;
  const r = await db.query<{ display_name: string }>(
    `SELECT display_name FROM companies WHERE id <> $1 AND phone = ANY($2::text[])
     UNION ALL SELECT c.display_name FROM market_members m JOIN companies c ON c.id = m.company_id WHERE c.id <> $1 AND m.licenses ?| $3::text[] LIMIT 1`,
    [companyId, [...new Set(phones)], [...new Set(licenses)]],
  );
  return r.rows[0]?.display_name ?? null;
}

export function judgeHomepage(
  text: string,
  url: string,
  company: SiteCompany,
  market: MarketId = DEFAULT_MARKET,
): { ok: boolean; reason: string } {
  const def = marketDef(market);
  const trade = def.trade === "hvac" ? "HVAC" : def.trade;
  if (text.length < 200) return { ok: false, reason: "too little text" };
  const numbers = numbersOnPage(text, company, market);
  if (numbers === "other license") return { ok: false, reason: "homepage shows another contractor's license number" };
  if (numbers) return { ok: true, reason: `homepage shows the company's own ${numbers} number` };
  const norm = normalizeForMatch(text);
  const fullName = textNamesCompany(norm, [company.display_name]);
  const domain = registrableDomain(url) ?? "";
  const label = domain.split(".")[0];
  // The looser rule needs an uncommon name word (not "air", "heat", "texas"...) in both the domain and the page.
  const pageWords = new Set(norm.replace(/[^a-z0-9 ]+/g, " ").split(" "));
  const rareWords = normalizeName(company.display_name).split(" ").filter((w) => w.length >= 4 && !COMMON_NAME_WORDS.has(w));
  const weakName = siteNamesCompany(text, company.display_name) && rareWords.some((w) => label.includes(w) && pageWords.has(w));
  if (!fullName && !weakName) return { ok: false, reason: "homepage does not name the company" };
  if (!TRADE_WORDS[def.trade].test(text)) return { ok: false, reason: `homepage is not about ${trade} work` };
  // "or" is an ordinary word, so Oregon's code counts only as written in an address.
  const inState = def.state === "OR" && /,\s*OR\b|\bOR,?\s+97\d{3}\b/.test(text);
  const places = [def.place.toLowerCase(), def.state !== "OR" && ` ${def.state.toLowerCase()} `, company.county?.toLowerCase(), company.hq_city?.toLowerCase()].filter(Boolean) as string[];
  const hay = ` ${norm.replace(/[^a-z0-9 ]+/g, " ")} `;
  if (!inState && !places.some((p) => hay.includes(p.startsWith(" ") ? p : ` ${p} `))) return { ok: false, reason: `homepage does not mention ${def.place} or the company's area` };
  return { ok: true, reason: fullName ? `homepage names the company in full, ${trade} work, ${def.place}` : `main name words on the homepage and an uncommon one in the domain, ${trade} work, ${def.place}` };
}

export async function findWebsite(
  ctx: CallContext,
  db: Db,
  company: SiteCompany & { id: string },
  market: MarketId = DEFAULT_MARKET,
): Promise<WebsiteDecision> {
  const def = marketDef(market);
  const place = company.hq_city ?? (company.county ? `${company.county.toLowerCase()} county` : "");
  // Quote the name without its legal suffix: pages write "Autumn Mechanical", rarely "Autumn Mechanical, Inc.".
  const core = normalizeName(company.display_name);
  const query = `"${core}" ${TRADES[def.trade].search} ${place} ${def.place}`.replace(/\s+/g, " ").trim();
  const s = await tavilySearch(ctx, "market:website_search", query, { maxResults: 8, country: "united states" });
  const tried: WebsiteDecision["tried"] = [];

  // One candidate per domain, own-site domains only, and domains that contain a name word first.
  const nameWords = core.split(" ").filter((w) => w.length >= 3 && !/^(air|heating|cooling|mechanical|services?|company|and|the|hvac|electric|electrical)$/.test(w));
  const domains: string[] = [];
  for (const r of s.results) {
    const d = identityDomain(r.url);
    if (d && !domains.includes(d)) domains.push(d);
  }
  const ranked = [...domains].sort((a, b) => Number(nameWords.some((w) => b.includes(w))) - Number(nameWords.some((w) => a.includes(w)))).slice(0, 3);

  for (const domain of ranked) {
    const hit = s.results.find((r) => identityDomain(r.url) === domain)!;
    const home = `https://${new URL(hit.url).hostname}/`;
    let page = await fetchPage(home, Date.now() + 20_000);
    let text = page.error ? "" : page.text;
    let via = "fetch";
    if ((!text || text.length < 200) && page.error !== ROBOTS_ERROR) {
      // Blocked, timed out or thin: try the search provider's extractor once (1 credit per 5 pages).
      const [ex] = await tavilyExtract(ctx, "market:website_extract", [home]);
      if (ex?.text && ex.text.length >= 200) {
        text = ex.text;
        via = "extract";
        page = { ...page, url: home, error: null, content_type: "text/html" };
      }
    }
    if (!text) {
      tried.push({ url: home, reason: `could not fetch (${page.error ?? "empty"})` });
      continue;
    }
    const clean = sanitizePageText(text);
    await savePage(db, null, company.id, {
      id: newId("p_"),
      url: page.url,
      registrable_domain: registrableDomain(page.url),
      content_type: page.content_type || "text/html",
      text: clean,
      text_status: "ok",
      retrieved_at: page.retrieved_at,
      source_date: page.source_date,
    });
    let v = judgeHomepage(clean, page.url, company, market);
    const owner = v.ok && !numbersOnPage(clean, company, market) ? await otherOwner(db, clean, company.id) : null;
    if (owner) v = { ok: false, reason: `homepage shows the phone or license number of ${owner}` };
    tried.push({ url: page.url, reason: via === "extract" ? `${v.reason} (read via extract)` : v.reason });
    if (v.ok) return { url: page.url, basis: v.reason, tried, query };
  }
  return { url: null, basis: s.error ? `search failed: ${s.error}` : ranked.length ? "no candidate passed the checks" : "search found no company websites", tried, query };
}

export async function nextCompaniesNeedingWebsite(db: Db, limit: number, market: MarketId = DEFAULT_MARKET) {
  const r = await db.query<SiteCompany & { id: string }>(
    `SELECT c.id, c.display_name, c.county, c.hq_city, c.phone, m.licenses FROM companies c
     JOIN market_members m ON m.company_id=c.id AND m.market=$1 AND m.active
     WHERE c.website_checked_at IS NULL AND c.primary_domain IS NULL
       AND NOT c.sole_proprietor
     ORDER BY (COALESCE(c.formed_on, m.licensed_since) IS NULL), m.license_count DESC, c.display_name
     LIMIT $2`,
    [market, limit],
  );
  return r.rows;
}

export async function saveWebsiteDecision(db: Db, companyId: string, d: WebsiteDecision) {
  const domain = d.url ? identityDomain(d.url) : null;
  if (domain) {
    const taken = await db.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM companies WHERE primary_domain=$1 AND id<>$2 LIMIT 1`, [domain, companyId]);
    if (taken.rows[0]) {
      // Two records, one website: usually one firm licensed in two counties. Record it, don't merge silently.
      d = { ...d, basis: `${d.basis}; same website as ${taken.rows[0].display_name} (${taken.rows[0].id})` };
    }
  }
  await db.query(
    `UPDATE companies SET website_checked_at=now(), website_match=$2, primary_domain=COALESCE($3, primary_domain), website_url=COALESCE($4, website_url), updated_at=now() WHERE id=$1`,
    [companyId, JSON.stringify(d), domain, d.url],
  );
}
