import type { CallContext } from "../ai/client";
import { sanitizePageText } from "../ai/stages";
import { newId, type Db } from "../db";
import { savePage } from "../db/repo";
import { identityDomain, registrableDomain } from "../domains";
import { normalizeForMatch, normalizeName, siteNamesCompany, textNamesCompany } from "../text";
import { fetchPage, ROBOTS_ERROR } from "../web/fetch";
import { tavilyExtract, tavilySearch } from "../web/tavily";
import { COMMON_NAME_WORDS, TX_HVAC } from "./import";

/**
 * Find a market company's own website. One search per company, then the code fetches up to
 * three candidate homepages and accepts one only when all of these hold on the stored text:
 *  1. it names the company (the full name as a phrase, or its two main name words plus one of
 *     them in the domain),
 *  2. it is about HVAC work,
 *  3. it points to Texas (the state, the county or the city).
 * Otherwise the company stays without a website. A wrong website is worse than none: every
 * later fact would be read from the wrong business.
 */
const HVAC_WORDS = /\b(hvac|air condition\w*|a\/c|heating|cooling|furnace|heat pump|refrigeration|ductwork|ac repair|mechanical contractor)\b/i;

export interface WebsiteDecision {
  url: string | null;
  basis: string;
  tried: Array<{ url: string; reason: string }>;
  query: string;
}

export function judgeHomepage(
  text: string,
  url: string,
  company: { display_name: string; county: string | null; hq_city: string | null },
): { ok: boolean; reason: string } {
  if (text.length < 200) return { ok: false, reason: "too little text" };
  const norm = normalizeForMatch(text);
  const fullName = textNamesCompany(norm, [company.display_name]);
  const domain = registrableDomain(url) ?? "";
  const label = domain.split(".")[0];
  // The looser rule needs an uncommon name word (not "air", "heat", "texas"...) in both the domain and the page.
  const pageWords = new Set(norm.replace(/[^a-z0-9 ]+/g, " ").split(" "));
  const rareWords = normalizeName(company.display_name).split(" ").filter((w) => w.length >= 4 && !COMMON_NAME_WORDS.has(w));
  const weakName = siteNamesCompany(text, company.display_name) && rareWords.some((w) => label.includes(w) && pageWords.has(w));
  if (!fullName && !weakName) return { ok: false, reason: "homepage does not name the company" };
  if (!HVAC_WORDS.test(text)) return { ok: false, reason: "homepage is not about HVAC work" };
  const places = ["texas", " tx ", company.county?.toLowerCase(), company.hq_city?.toLowerCase()].filter(Boolean) as string[];
  const hay = ` ${norm.replace(/[^a-z0-9 ]+/g, " ")} `;
  if (!places.some((p) => hay.includes(p.startsWith(" ") ? p : ` ${p} `))) return { ok: false, reason: "homepage does not mention Texas or the company's area" };
  return { ok: true, reason: fullName ? "homepage names the company in full, HVAC work, Texas" : "main name words on the homepage and an uncommon one in the domain, HVAC work, Texas" };
}

export async function findWebsite(
  ctx: CallContext,
  db: Db,
  company: { id: string; display_name: string; county: string | null; hq_city: string | null },
): Promise<WebsiteDecision> {
  const place = company.hq_city ?? (company.county ? `${company.county.toLowerCase()} county` : "");
  // Quote the name without its legal suffix: pages write "Autumn Mechanical", rarely "Autumn Mechanical, Inc.".
  const core = normalizeName(company.display_name);
  const query = `"${core}" HVAC ${place} Texas`.replace(/\s+/g, " ").trim();
  const s = await tavilySearch(ctx, "market:website_search", query, { maxResults: 8, country: "united states" });
  const tried: WebsiteDecision["tried"] = [];

  // One candidate per domain, own-site domains only, and domains that contain a name word first.
  const nameWords = core.split(" ").filter((w) => w.length >= 3 && !/^(air|heating|cooling|mechanical|services?|company|and|the|hvac)$/.test(w));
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
    const v = judgeHomepage(clean, page.url, company);
    tried.push({ url: page.url, reason: via === "extract" ? `${v.reason} (read via extract)` : v.reason });
    if (v.ok) return { url: page.url, basis: v.reason, tried, query };
  }
  return { url: null, basis: s.error ? `search failed: ${s.error}` : ranked.length ? "no candidate passed the checks" : "search found no company websites", tried, query };
}

export async function nextCompaniesNeedingWebsite(db: Db, limit: number) {
  const r = await db.query<{ id: string; display_name: string; county: string | null; hq_city: string | null }>(
    `SELECT c.id, c.display_name, c.county, c.hq_city FROM companies c
     JOIN market_members m ON m.company_id=c.id AND m.market=$1 AND m.active
     WHERE c.website_checked_at IS NULL AND c.primary_domain IS NULL
       AND NOT COALESCE((c.identity_keys->>'sole_proprietor')::boolean, false)
     ORDER BY (c.formed_on IS NULL), jsonb_array_length(COALESCE(c.identity_keys->'tx_ac_licenses','[]'::jsonb)) DESC, c.display_name
     LIMIT $2`,
    [TX_HVAC, limit],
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
