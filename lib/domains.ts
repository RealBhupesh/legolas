import { parse } from "tldts";

/** Registrable domain via the Public Suffix List, private suffixes on. */
export function registrableDomain(url: string): string | null {
  try {
    const r = parse(url, { allowPrivateDomains: true });
    return r.domain ?? null;
  } catch {
    return null;
  }
}

/** Hosts that are never a company identity: social, directory, maps, review, marketplaces. */
const NON_IDENTITY_DOMAINS = new Set([
  "linkedin.com",
  "facebook.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "tiktok.com",
  "pinterest.com",
  "yelp.com",
  "bbb.org",
  "google.com",
  "goo.gl",
  "g.page",
  "mapquest.com",
  "apple.com",
  "bing.com",
  "yellowpages.com",
  "superpages.com",
  "manta.com",
  "angi.com",
  "angieslist.com",
  "homeadvisor.com",
  "thumbtack.com",
  "houzz.com",
  "nextdoor.com",
  "porch.com",
  "buildzoom.com",
  "indeed.com",
  "glassdoor.com",
  "ziprecruiter.com",
  "crunchbase.com",
  "zoominfo.com",
  "dnb.com",
  "owler.com",
  "growjo.com",
  "rocketreach.co",
  "apollo.io",
  "zippia.com",
  "cbinsights.com",
  "pitchbook.com",
  "buzzfile.com",
  "opencorporates.com",
  "bizapedia.com",
  "wikipedia.org",
  "chamberofcommerce.com",
  "bloomberg.com",
  "bizbuysell.com",
  "bizquest.com",
  "businessesforsale.com",
  "businessbroker.net",
  "loopnet.com",
  "dealstream.com",
  "axial.net",
  "flippa.com",
  "sunbeltnetwork.com",
  "transworld.com",
  "murphybusiness.com",
  "tavily.com",
  // Seen as false candidates in website searches: directories, review widgets, manufacturer dealer pages.
  "procore.com",
  "birdeye.com",
  "carrier.com",
  "trane.com",
  "lennox.com",
  "goodmanmfg.com",
  "rheem.com",
  "daikinac.com",
  "ruud.com",
  "yahoo.com",
  "dandb.com",
  "opengovus.com",
  "bizprofile.net",
]);

export const BROKER_DOMAINS = new Set([
  "bizbuysell.com",
  "bizquest.com",
  "businessesforsale.com",
  "businessbroker.net",
  "loopnet.com",
  "dealstream.com",
  "axial.net",
  "flippa.com",
  "sunbeltnetwork.com",
  "transworld.com",
  "murphybusiness.com",
  "globalbx.com",
  "businessmart.com",
]);

export const THIRD_PARTY_DATA_DOMAINS = new Set([
  "zoominfo.com",
  "dnb.com",
  "owler.com",
  "growjo.com",
  "rocketreach.co",
  "apollo.io",
  "zippia.com",
  "cbinsights.com",
  "pitchbook.com",
  "buzzfile.com",
  "crunchbase.com",
  "manta.com",
  "bizapedia.com",
  "craft.co",
  "kona-equity.com",
  "konaequity.com",
  "leadiq.com",
  "signalhire.com",
  "datanyze.com",
  "macrotrends.net",
  "tavily.com",
]);

export function isNonIdentityUrl(url: string): boolean {
  let r;
  try {
    r = parse(url, { allowPrivateDomains: true });
  } catch {
    return true;
  }
  if (!r.domain) return true;
  // Website-builder and generic hosting subdomains (wixsite.com, github.io, ...).
  if (r.isPrivate) return true;
  if (NON_IDENTITY_DOMAINS.has(r.domain)) return true;
  if (BROKER_DOMAINS.has(r.domain) || THIRD_PARTY_DATA_DOMAINS.has(r.domain)) return true;
  return false;
}

/** The company's own-site registrable domain, or null if the URL is not an identity. */
export function identityDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  const withScheme = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  if (isNonIdentityUrl(withScheme)) return null;
  return registrableDomain(withScheme);
}
