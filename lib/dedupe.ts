import { FUZZY_FLAG_THRESHOLD, FUZZY_MERGE_THRESHOLD } from "./config";
import { nameSimilarity, normalizeAddress, normalizeName, normalizePhone } from "./text";

/**
 * Conservative dedupe: merge only on corroborated identity, flag everything else.
 * A wrong merge mixes two companies' evidence, which is worse than a visible duplicate.
 */

export interface DedupeCompany {
  id: string;
  display_name: string;
  /** Own-site registrable domain; null when the company has no website identity. */
  primary_domain: string | null;
  state: string | null;
  /** Raw values from facts that passed verification. */
  verified_phones: string[];
  verified_addresses: string[];
}

export interface IdentityKeys {
  domain: string | null;
  phones: string[];
  addresses: string[]; // "street|zip"
  name: string;
}

export function identityKeys(c: DedupeCompany): IdentityKeys {
  return {
    domain: c.primary_domain,
    phones: [...new Set(c.verified_phones.map(normalizePhone).filter((p): p is string => !!p))],
    addresses: [
      ...new Set(
        c.verified_addresses
          .map(normalizeAddress)
          .filter((a): a is { street: string; zip: string } => !!a)
          .map((a) => `${a.street}|${a.zip}`),
      ),
    ],
    name: normalizeName(c.display_name),
  };
}

export interface MergeLogEntry {
  kept_company_id: string;
  merged_company_id: string;
  matched_key: string;
}

export interface DedupeResult {
  /** merged id -> kept id */
  mergedInto: Map<string, string>;
  merges: MergeLogEntry[];
  flags: Map<string, string[]>;
  /** kept id -> extra domains recorded from merged companies */
  extraDomains: Map<string, string[]>;
}

const intersects = (a: string[], b: string[]) => a.some((x) => b.includes(x));

type Decision = { action: "merge"; key: string } | { action: "flag"; flagA: string; flagB: string } | { action: "none" };

export function decide(a: DedupeCompany, b: DedupeCompany): Decision {
  const ka = identityKeys(a);
  const kb = identityKeys(b);
  const samePhone = intersects(ka.phones, kb.phones);
  const sameAddress = intersects(ka.addresses, kb.addresses);
  const sim = nameSimilarity(a.display_name, b.display_name);

  if (ka.domain && kb.domain && ka.domain === kb.domain) {
    if (ka.name && ka.name === kb.name) return { action: "merge", key: `domain:${ka.domain}+name` };
    return {
      action: "flag",
      flagA: `shares a domain with ${b.display_name}`,
      flagB: `shares a domain with ${a.display_name}`,
    };
  }
  if (ka.domain && kb.domain && ka.domain !== kb.domain) {
    if (samePhone && sameAddress) return { action: "merge", key: "phone+address (different domains)" };
  }
  if (!ka.domain || !kb.domain) {
    if ((samePhone || sameAddress) && sim >= FUZZY_MERGE_THRESHOLD) {
      return { action: "merge", key: `${samePhone ? "phone" : "address"}+similar_name(${sim})` };
    }
  }
  const differentVerified =
    (ka.phones.length > 0 && kb.phones.length > 0 && !samePhone) ||
    (ka.addresses.length > 0 && kb.addresses.length > 0 && !sameAddress);
  if (ka.name && ka.name === kb.name && differentVerified) {
    return { action: "none" }; // common names: different verified phone/address means different businesses
  }
  if (sim >= FUZZY_FLAG_THRESHOLD && a.state && b.state && a.state === b.state) {
    return {
      action: "flag",
      flagA: `possible duplicate of ${b.display_name}`,
      flagB: `possible duplicate of ${a.display_name}`,
    };
  }
  return { action: "none" };
}

/** Pairwise decisions with union-find for merges. The earlier company is kept. */
export function dedupeCompanies(list: DedupeCompany[]): DedupeResult {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let p = parent.get(id) ?? id;
    while (p !== (parent.get(p) ?? p)) p = parent.get(p) ?? p;
    return p;
  };
  const flags = new Map<string, string[]>();
  const addFlag = (id: string, f: string) => {
    const arr = flags.get(id) ?? [];
    if (!arr.includes(f)) arr.push(f);
    flags.set(id, arr);
  };
  const merges: MergeLogEntry[] = [];
  const extraDomains = new Map<string, string[]>();
  const index = new Map(list.map((c, i) => [c.id, i]));

  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      const d = decide(a, b);
      if (d.action === "merge") {
        const ra = find(a.id);
        const rb = find(b.id);
        if (ra === rb) continue;
        const [kept, merged] = (index.get(ra) ?? 0) <= (index.get(rb) ?? 0) ? [ra, rb] : [rb, ra];
        parent.set(merged, kept);
        merges.push({ kept_company_id: kept, merged_company_id: merged, matched_key: d.key });
        const mergedCo = list[index.get(merged)!];
        const keptCo = list[index.get(kept)!];
        if (mergedCo.primary_domain && mergedCo.primary_domain !== keptCo.primary_domain) {
          extraDomains.set(kept, [...(extraDomains.get(kept) ?? []), mergedCo.primary_domain]);
        }
      } else if (d.action === "flag") {
        addFlag(a.id, d.flagA);
        addFlag(b.id, d.flagB);
      }
    }
  }
  const mergedInto = new Map<string, string>();
  for (const c of list) {
    const root = find(c.id);
    if (root !== c.id) mergedInto.set(c.id, root);
  }
  // Move flags of merged companies onto the kept one, dropping self-references.
  for (const [merged, kept] of mergedInto) {
    for (const f of flags.get(merged) ?? []) addFlag(kept, f);
    flags.delete(merged);
  }
  return { mergedInto, merges, flags, extraDomains };
}
