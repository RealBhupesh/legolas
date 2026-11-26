import { WEIGHTS } from "./config";
import { factYear } from "./financial";
import { stateFromText } from "./geo";
import { formatRange } from "./money";
import { normalizeForMatch } from "./text";
import type {
  CompanyFact,
  CompanyIdentity,
  Criteria,
  EstimatedSize,
  FinancialFact,
  MissingItem,
  OwnershipType,
  Page,
  ResultGroup,
  ScorePart,
  ScoreResult,
} from "./types";

/**
 * scoreCompany is a pure function. The model never produces a score. Only facts with status
 * source_states earn points; unverified, unsupported and unknown facts add zero to every part.
 */

const METRIC_LABEL: Record<string, string> = {
  revenue: "revenue",
  ebitda: "EBITDA",
  sde: "SDE",
  net_income: "net income",
};

const SOURCE_LABEL: Record<string, string> = {
  company_reported: "company site",
  news_report: "news report",
  third_party_estimate: "third-party estimate",
  broker_listing: "broker listing",
  our_calculation: "our calculation",
  unknown: "unknown source",
};

function describe(f: FinancialFact): string {
  const y = factYear(f);
  return `${METRIC_LABEL[f.metric]} of ${formatRange(f.value_low, f.value_high, f.currency)} (${y ?? "undated"}, ${SOURCE_LABEL[f.source_type]})`;
}

function rangeOf(c: Criteria): { min: number; max: number } {
  return { min: c.size_min ?? 0, max: c.size_max ?? Number.POSITIVE_INFINITY };
}

function inside(f: FinancialFact, c: Criteria): boolean {
  const { min, max } = rangeOf(c);
  return f.value_low >= min && f.value_high <= max;
}

function overlaps(f: FinancialFact, c: Criteria): boolean {
  const { min, max } = rangeOf(c);
  return f.value_high >= min && f.value_low <= max;
}

function isCurrentPeriod(f: FinancialFact): boolean {
  return (f.period_type === "annual" || f.period_type === "ttm") && !f.stale && !f.undated && !f.conflict;
}

function isReported(f: FinancialFact): boolean {
  return f.source_type === "company_reported" || f.source_type === "news_report";
}

interface SizeOutcome {
  points: number;
  reason: string;
  link: string | null;
  currentOutOfRange: FinancialFact | null;
  flags: string[];
  estimate?: "overlaps" | "outside";
}

function scoreSize(financial: FinancialFact[], c: Criteria, estimate: EstimatedSize | null = null): SizeOutcome {
  const flags: string[] = [];
  const metric = METRIC_LABEL[c.size_metric];
  const verified = financial.filter((f) => f.verification_status === "source_states");
  const matching = verified.filter((f) => f.metric === c.size_metric && f.currency === c.currency);

  // Flags describe the figures that can count for this thesis, not every figure on file.
  for (const f of matching) {
    if (f.stale) flags.push("stale");
    if (f.undated) flags.push("undated");
    if (f.conflict) flags.push("conflict");
    if (f.period_type === "run_rate") flags.push("run_rate");
    if (f.source_type_from_model) flags.push("source_type_from_model");
  }

  // 35: reported, current, in range, not model-typed.
  const confirmed = matching.find(
    (f) => isReported(f) && !f.source_type_from_model && isCurrentPeriod(f) && inside(f, c),
  );
  if (confirmed) {
    return {
      points: WEIGHTS.size.confirmed,
      reason: `Size ${WEIGHTS.size.confirmed} of ${WEIGHTS.size.max}: source states ${describe(confirmed)}, inside the target range.`,
      link: confirmed.source_url,
      currentOutOfRange: null,
      flags,
    };
  }

  // 15: reported but stale / undated / run-rate / unspecified / conflicting / straddling / model-typed.
  const weak = matching.find(
    (f) => isReported(f) && f.period_type !== "quarterly" && overlaps(f, c),
  );
  if (weak) {
    const why: string[] = [];
    if (weak.stale) why.push("stale");
    if (weak.undated) why.push("undated");
    if (weak.conflict) why.push("conflicts with another figure");
    if (weak.period_type === "run_rate") why.push("run-rate");
    if (weak.period_type === "unspecified") why.push("period not stated");
    if (weak.source_type_from_model) why.push("source type only suggested by the model");
    if (!inside(weak, c)) {
      why.push("range straddles the target");
      flags.push("range_straddles");
    }
    return {
      points: WEIGHTS.size.weak,
      reason: `Size ${WEIGHTS.size.weak} of ${WEIGHTS.size.max}: ${describe(weak)} is in range but ${why.join(", ") || "not current"}.`,
      link: weak.source_url,
      currentOutOfRange: null,
      flags,
    };
  }

  const modeled = matching.find((f) => f.source_type === "our_calculation" && overlaps(f, c));
  if (modeled) {
    flags.push("modeled");
    return {
      points: WEIGHTS.size.modeled,
      reason: `Size ${WEIGHTS.size.modeled} of ${WEIGHTS.size.max}: our calculation (${modeled.derivation?.formula ?? "revenue × margin"}) gives ${formatRange(modeled.value_low, modeled.value_high, modeled.currency)}, which overlaps the target. Not a reported figure.`,
      link: modeled.derivation?.revenue_source_url ?? null,
      currentOutOfRange: null,
      flags,
    };
  }

  const thirdParty = matching.find(
    (f) => (f.source_type === "third_party_estimate" || f.source_type === "broker_listing") && overlaps(f, c),
  );
  if (thirdParty) {
    return {
      points: WEIGHTS.size.thirdParty,
      reason: `Size ${WEIGHTS.size.thirdParty} of ${WEIGHTS.size.max}: ${describe(thirdParty)} overlaps the target. Not company-reported.`,
      link: thirdParty.source_url,
      currentOutOfRange: null,
      flags,
    };
  }

  const currentOut = matching.find((f) => isReported(f) && !f.source_type_from_model && isCurrentPeriod(f) && !overlaps(f, c));

  // Estimated tier: only when nothing found on the web counts, and never against a current reported figure.
  const est = estimate && estimate.metric === c.size_metric && estimate.currency === c.currency ? estimate : null;
  if (est && !currentOut) {
    const range = formatRange(est.low, est.high, est.currency);
    if (est.high >= rangeOf(c).min && est.low <= rangeOf(c).max) {
      flags.push("estimated");
      return {
        points: WEIGHTS.size.estimated,
        reason: `Size ${WEIGHTS.size.estimated} of ${WEIGHTS.size.max}: estimated ${metric} ${range} (${est.method}; ${est.basis}) overlaps the target. An estimate, not a reported figure.`,
        link: null,
        currentOutOfRange: null,
        flags,
        estimate: "overlaps",
      };
    }
    return {
      points: 0,
      reason: `Size 0 of ${WEIGHTS.size.max}: no ${metric} figure found; estimated ${metric} ${range} (${est.method}; ${est.basis}) is outside the target.`,
      link: null,
      currentOutOfRange: null,
      flags: [...flags, "estimate_outside"],
      estimate: "outside",
    };
  }

  // Explain the zero.
  let reason = `Size 0 of ${WEIGHTS.size.max}: no ${metric} figure found.`;
  let link: string | null = null;
  if (currentOut) {
    reason = `Size 0 of ${WEIGHTS.size.max}: source states ${describe(currentOut)}, which is outside the target range.`;
    link = currentOut.source_url;
  } else if (matching.length > 0) {
    const f = matching[0];
    reason = `Size 0 of ${WEIGHTS.size.max}: ${describe(f)} does not qualify (${f.period_type === "quarterly" ? "quarterly figure" : "out of range"}).`;
    link = f.source_url;
  } else {
    const otherMetric = verified.find((f) => f.metric !== c.size_metric && f.source_type !== "our_calculation");
    const wrongCurrency = verified.find((f) => f.metric === c.size_metric && f.currency !== c.currency);
    const unverified = financial.find((f) => f.metric === c.size_metric && f.verification_status !== "source_states");
    if (wrongCurrency) {
      reason += ` A ${metric} figure in ${wrongCurrency.currency} is not used against a ${c.currency} range.`;
      link = wrongCurrency.source_url;
    } else if (otherMetric) {
      reason += ` ${describe(otherMetric)[0].toUpperCase()}${describe(otherMetric).slice(1)} is not used${
        c.size_metric === "ebitda" && otherMetric.metric === "revenue" ? " because no margin benchmark exists for this industry" : " for a different metric"
      }.`;
      link = otherMetric.source_url;
    } else if (unverified) {
      reason += ` A claimed ${metric} figure failed verification (${unverified.verification_reason ?? unverified.verification_status}).`;
      link = unverified.source_url;
    }
  }
  return { points: 0, reason, link, currentOutOfRange: currentOut ?? null, flags };
}

function keywordMatch(text: string, keywords: string[]): string | null {
  const t = ` ${normalizeForMatch(text).replace(/[^a-z0-9 ]+/g, " ")} `;
  for (const k of keywords) {
    const kn = normalizeForMatch(k).replace(/[^a-z0-9 ]+/g, " ").trim();
    if (!kn) continue;
    // Allow simple plural/singular variation.
    const stem = kn.replace(/s$/, "");
    if (t.includes(` ${kn} `) || t.includes(` ${stem} `) || t.includes(` ${stem}s `) || t.includes(` ${stem}ing `)) return k;
  }
  return null;
}

export interface ScoreInput {
  company: CompanyIdentity;
  facts: CompanyFact[];
  financial: FinancialFact[];
  pages: Map<string, Page>;
  criteria: Criteria;
  /** Flags from dedupe, e.g. "possible duplicate of X". */
  extraFlags?: string[];
  /** Size estimate from the market data, in the thesis metric. */
  estimate?: EstimatedSize | null;
}

function verifiedFacts(facts: CompanyFact[], field: CompanyFact["field"]): CompanyFact[] {
  return facts.filter((f) => f.field === field && f.verification_status === "source_states");
}

function inTargetGeo(state: string | null, c: Criteria): boolean | null {
  if (!state) return null;
  if (c.geography.states.length > 0) return c.geography.states.includes(state);
  if (!c.geography.country || c.geography.country === "US") return true;
  return null;
}

export function scoreCompany(input: ScoreInput): ScoreResult {
  const { company, facts, financial, pages, criteria: c } = input;
  const parts: ScorePart[] = [];
  const flags = new Set<string>(input.extraFlags ?? []);

  // Size
  const size = scoreSize(financial, c, input.estimate ?? null);
  size.flags.forEach((f) => flags.add(f));
  parts.push({ key: "size", label: "Size fit", points: size.points, max: WEIGHTS.size.max, reason: size.reason, link: size.link });

  // Industry: verified description/service quote from the company's own site.
  const ownSite = (f: CompanyFact) => {
    const p = pages.get(f.page_id);
    return !!p && !!company.primary_domain && p.registrable_domain === company.primary_domain;
  };
  const industryFacts = [...verifiedFacts(facts, "service"), ...verifiedFacts(facts, "description")].filter(ownSite);
  let industryPoints = 0;
  let industryReason = `Industry 0 of ${WEIGHTS.industry.max}: no verified description or service quote from the company's own site matches the thesis.`;
  let industryLink: string | null = null;
  const main = [c.industry_key, ...c.industry_keywords, ...c.synonyms].filter(Boolean);
  for (const f of industryFacts) {
    const hit = keywordMatch(f.quote, main);
    if (hit) {
      industryPoints = WEIGHTS.industry.match;
      industryReason = `Industry ${industryPoints} of ${WEIGHTS.industry.max}: own site says "${f.quote.slice(0, 120)}" (matches "${hit}").`;
      industryLink = pages.get(f.page_id)?.url ?? null;
      break;
    }
  }
  if (industryPoints === 0) {
    for (const f of industryFacts) {
      const hit = keywordMatch(f.quote, c.adjacent_keywords);
      if (hit) {
        industryPoints = WEIGHTS.industry.adjacent;
        industryReason = `Industry ${industryPoints} of ${WEIGHTS.industry.max}: own site matches only the adjacent keyword "${hit}".`;
        industryLink = pages.get(f.page_id)?.url ?? null;
        break;
      }
    }
  }
  parts.push({ key: "industry", label: "Industry fit", points: industryPoints, max: WEIGHTS.industry.max, reason: industryReason, link: industryLink });

  // Location
  let locPoints = 0;
  let locReason = `Location 0 of ${WEIGHTS.location.max}: no verified address.`;
  let locLink: string | null = null;
  let hqOutside = false;
  const hq = verifiedFacts(facts, "hq_address");
  const ops = verifiedFacts(facts, "operating_location");
  for (const f of hq) {
    const st = stateFromText(f.quote);
    const ok = inTargetGeo(st, c);
    if (ok) {
      locPoints = WEIGHTS.location.hq;
      locReason = `Location ${locPoints} of ${WEIGHTS.location.max}: verified HQ in ${st} (${c.geography.description || "target"}).`;
      locLink = pages.get(f.page_id)?.url ?? null;
      break;
    }
    if (ok === false) {
      hqOutside = true;
      locReason = `Location 0 of ${WEIGHTS.location.max}: verified HQ in ${st}, outside ${c.geography.description || "the target"}.`;
      locLink = pages.get(f.page_id)?.url ?? null;
    }
  }
  if (locPoints === 0) {
    for (const f of ops) {
      const st = stateFromText(f.quote);
      if (inTargetGeo(st, c)) {
        locPoints = WEIGHTS.location.operating;
        locReason = `Location ${locPoints} of ${WEIGHTS.location.max}: verified operating location in ${st}; HQ ${hqOutside ? "elsewhere" : "unknown"}.`;
        locLink = pages.get(f.page_id)?.url ?? null;
        break;
      }
    }
  }
  const locationOutside = hqOutside && locPoints === 0;
  parts.push({ key: "location", label: "Location fit", points: locPoints, max: WEIGHTS.location.max, reason: locReason, link: locLink });

  // Evidence strength: distinct registrable domains holding at least one source_states fact.
  const domains = new Set<string>();
  for (const f of facts) {
    if (f.verification_status !== "source_states") continue;
    const d = pages.get(f.page_id)?.registrable_domain;
    if (d) domains.add(d);
  }
  for (const f of financial) {
    if (f.verification_status !== "source_states" || f.source_type === "our_calculation" || !f.page_id) continue;
    const d = pages.get(f.page_id)?.registrable_domain;
    if (d) domains.add(d);
  }
  const n = Math.min(domains.size, 3);
  const evPoints = WEIGHTS.evidence.byDomains[n];
  parts.push({
    key: "evidence",
    label: "Evidence strength",
    points: evPoints,
    max: WEIGHTS.evidence.max,
    reason: `Evidence ${evPoints} of ${WEIGHTS.evidence.max}: ${domains.size} distinct domain${domains.size === 1 ? "" : "s"} with verified facts${domains.size ? ` (${[...domains].join(", ")})` : ""}.`,
    link: null,
  });

  // Ownership preference (a thesis filter, not a willingness-to-sell signal).
  const own = verifiedFacts(facts, "ownership").find((f) => f.ownership_type && f.ownership_type !== "unknown");
  const ownType: OwnershipType = own?.ownership_type ?? "unknown";
  const pref = c.ownership[ownType] ?? "neutral";
  const ownPoints = pref === "preferred" ? WEIGHTS.ownership.preferred : pref === "neutral" ? WEIGHTS.ownership.neutral : 0;
  parts.push({
    key: "ownership",
    label: "Ownership preference",
    points: ownPoints,
    max: WEIGHTS.ownership.max,
    reason: `Ownership ${ownPoints} of ${WEIGHTS.ownership.max}: ${own ? `verified ${ownType.replace(/_/g, " ")}` : "no verified ownership (treated as unknown)"}, set to ${pref}.`,
    link: own ? pages.get(own.page_id)?.url ?? null : null,
  });

  const total = parts.reduce((s, p) => s + p.points, 0);

  // Missing items, sorted by points at stake.
  const missing: MissingItem[] = parts
    .filter((p) => p.points < p.max)
    .map((p) => ({ part: p.key, points_at_stake: p.max - p.points, text: missingText(p, c) }))
    .sort((a, b) => b.points_at_stake - a.points_at_stake);

  // Group
  let group: ResultGroup;
  let groupReason: string;
  const ownershipExcluded = own !== undefined && pref === "exclude";
  if (ownershipExcluded) {
    group = "outside";
    groupReason = `Ownership type ${ownType.replace(/_/g, " ")} is set to exclude.`;
  } else if (c.geography_required && locationOutside) {
    group = "outside";
    groupReason = "Verified HQ is outside the required geography.";
  } else if (size.points === WEIGHTS.size.confirmed) {
    group = "confirmed";
    groupReason = "Reported figure in range.";
  } else if (size.currentOutOfRange && c.size_required) {
    group = "outside";
    groupReason = `Current reported ${METRIC_LABEL[c.size_metric]} is outside the target range.`;
  } else if (size.points === WEIGHTS.size.modeled || size.points === WEIGHTS.size.thirdParty) {
    group = "possible";
    groupReason = "Modeled or third-party range overlaps target.";
  } else if (size.estimate === "overlaps") {
    group = "possible";
    groupReason = "Estimated size overlaps target; no reported figure.";
  } else {
    group = "needs_checking";
    groupReason =
      size.points === WEIGHTS.size.weak
        ? "In-range figure is not current or not clean."
        : size.estimate === "outside"
          ? `No current ${METRIC_LABEL[c.size_metric]} figure found; the estimate falls outside the target.`
          : `No current ${METRIC_LABEL[c.size_metric]} figure found.`;
  }

  return { group, total, parts, missing, flags: [...flags], group_reason: groupReason };
}

function missingText(p: ScorePart, c: Criteria): string {
  const metric = METRIC_LABEL[c.size_metric];
  switch (p.key) {
    case "size":
      return p.points === 0
        ? `Get a current, company-reported ${metric} figure (annual or TTM).`
        : `Confirm current ${metric} with the company (have: ${p.points} of ${p.max}).`;
    case "industry":
      return "Confirm core services match the thesis from the company's own site.";
    case "location":
      return "Confirm headquarters address.";
    case "evidence":
      return "Find independent sources (news, filings) that corroborate the company.";
    case "ownership":
      return "Confirm ownership type.";
  }
}

export const GROUP_ORDER: ResultGroup[] = ["confirmed", "possible", "needs_checking", "outside"];

export const GROUP_LABEL: Record<ResultGroup, string> = {
  confirmed: "Confirmed match: reported figure in range",
  possible: "Possible match: modeled or estimated range overlaps target",
  needs_checking: "Needs checking",
  outside: "Outside criteria",
};
