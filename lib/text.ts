/** Normalize text for quote matching: case, whitespace, curly quotes, dashes. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐‑‒–—―−﹘﹣－]/g, "-")
    .replace(/[  -​  　]/g, " ")
    .replace(/[‌‍﻿]/g, "")
    // Markdown-style emphasis from text extractors ("75+_Locations_", "**Since 1996**") is formatting.
    .replace(/[_*]+/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export type QuoteBoundary = (before: string, after: string) => boolean;

/** Find a normalized quote, optionally skipping occurrences whose edges cut through evidence. */
export function locateQuote(pageText: string, quote: string, accepts?: QuoteBoundary): { sentence: string } | null {
  return locateNormalized(normalizeForMatch(pageText), quote, accepts);
}

/** locateQuote for text that already went through normalizeForMatch. */
export function locateNormalized(text: string, quote: string, accepts?: QuoteBoundary): { sentence: string } | null {
  const q = normalizeForMatch(quote);
  if (q.length < 4) return null;
  const windowChars = 300;
  for (let idx = text.indexOf(q); idx >= 0; idx = text.indexOf(q, idx + 1)) {
    const end = idx + q.length;
    const before = text.slice(Math.max(0, idx - windowChars), idx);
    const after = text.slice(end, end + windowChars);
    if (accepts && !accepts(before, after)) continue;
    // Sentence boundary: terminal punctuation followed by a space, excluding common abbreviations.
    let lastStop = -1;
    for (const m of before.matchAll(/(?<!\b(?:inc|co|corp|ltd|llc|st|mr|mrs|ms|dr|jr|sr|no|vs|u\.s))[.!?] /g)) {
      lastStop = m.index ?? lastStop;
    }
    const startPart = lastStop >= 0 ? before.slice(lastStop + 2) : before;
    const stopMatch = after.match(/[.!?](\s|$)/);
    const endPart = stopMatch && stopMatch.index !== undefined ? after.slice(0, stopMatch.index + 1) : after;
    return { sentence: startPart + q + endPart };
  }
  return null;
}

const LEGAL_SUFFIXES = new Set([
  "inc",
  "incorporated",
  "llc",
  "l l c",
  "ltd",
  "limited",
  "co",
  "corp",
  "corporation",
  "company",
  "lp",
  "llp",
  "pllc",
  "pc",
  "plc",
  "the",
]);

/** Normalize a company name for identity comparison. */
export function normalizeName(name: string): string {
  const base = normalizeForMatch(name)
    .replace(/&/g, " and ")
    .replace(/\bl\.l\.c\.?/g, "llc")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = base.split(" ").filter((t) => t && !LEGAL_SUFFIXES.has(t));
  return tokens.join(" ");
}

/** Does the (normalized) text name this company or one of its aliases? */
export function textNamesCompany(normalizedText: string, names: string[]): boolean {
  const hay = ` ${normalizedText.replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ")} `;
  for (const n of names) {
    const core = normalizeName(n);
    if (core.length < 3) continue;
    if (hay.includes(` ${core} `) || spelledOut(hay, core)) return true;
  }
  return false;
}

/** The same letters split differently: "E.S.H. Electric" for "ESH Electric", "Gold Sun" for "Goldsun". */
function spelledOut(hay: string, core: string): boolean {
  const target = core.replace(/ /g, "");
  if (target.length < 6) return false;
  const words = hay.trim().split(" ");
  for (let i = 0; i < words.length; i++) {
    let joined = "";
    for (let j = i; j < words.length && joined.length < target.length && target.startsWith(joined); j++) joined += words[j];
    if (joined === target) return true;
  }
  return false;
}

/** Levenshtein distance. */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Token-sort similarity on normalized names, 0..100. */
export function nameSimilarity(a: string, b: string): number {
  const sa = normalizeName(a).split(" ").sort().join(" ");
  const sb = normalizeName(b).split(" ").sort().join(" ");
  if (!sa || !sb) return 0;
  const d = levenshtein(sa, sb);
  return Math.round((1 - d / Math.max(sa.length, sb.length)) * 100);
}

export function normalizePhone(p: string): string | null {
  const digits = p.replace(/\D/g, "");
  const d = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return d.length >= 10 ? d : null;
}

export function normalizeAddress(a: string): { street: string; zip: string } | null {
  const n = normalizeForMatch(a);
  const zip = n.match(/\b(\d{5})(?:-\d{4})?\b/);
  const street = n.match(/^\s*(\d+[a-z]?\s+[a-z0-9 .'-]+?)(?:,|\s+(?:suite|ste|unit|#)\b|$)/);
  if (!zip || !street) return null;
  const s = street[1]
    .replace(/\bstreet\b/g, "st")
    .replace(/\bavenue\b/g, "ave")
    .replace(/\broad\b/g, "rd")
    .replace(/\bboulevard\b/g, "blvd")
    .replace(/\bdrive\b/g, "dr")
    .replace(/\bhighway\b/g, "hwy")
    .replace(/[.']/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return { street: s, zip: zip[1] };
}

/** Words that describe a business rather than name it. */
const NAME_GENERIC = new Set(
  "inc llc co corp company companies dist distributing distribution distributors distributor foods food services service group the and of via acquisition heating cooling air conditioning hvac landscaping landscape lawn care mechanical systems enterprises holdings".split(" "),
);

/**
 * Does a page (title + text) name this company? Used before a website is trusted as the
 * company's own identity: a guessed or directory URL must not lend its text to the company.
 */
export function siteNamesCompany(pageText: string, name: string): boolean {
  const words = new Set(normalizeForMatch(pageText).replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").split(" ").filter(Boolean));
  const core = normalizeName(name).split(" ").filter(Boolean);
  const significant = core.filter((t) => !NAME_GENERIC.has(t) && t.length >= 2).slice(0, 2);
  const needed = significant.length ? significant : core.slice(0, 2);
  return needed.length > 0 && needed.every((t) => words.has(t));
}

const TELLING = /[$€£]\s?\d|\b(revenue|ebitda|sales|turnover|profit|earnings|margin|acquir\w*|acquisition|merger|owned|owner|founded|founder|family[- ]owned|private equity|portfolio|subsidiary|headquarter\w*)\b/i;

/**
 * What the model reads of a page too long for its budget: the opening, then the lines around money
 * and ownership words wherever they are. Gaps are marked, and quotes are checked against the whole page.
 */
export function excerpt(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const opening = Math.floor(budget * 0.5);
  const lines = text.slice(opening).split("\n");
  const keep = new Set<number>();
  let used = opening;
  for (let i = 0; i < lines.length; i++) {
    if (!TELLING.test(lines[i])) continue;
    for (const j of [i - 1, i, i + 1]) {
      const cost = (lines[j]?.length ?? 0) + 8;
      if (j < 0 || j >= lines.length || keep.has(j) || used + cost > budget) continue;
      keep.add(j);
      used += cost;
    }
  }
  if (!keep.size) return text.slice(0, budget);
  let out = text.slice(0, opening);
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    out += `${i === last + 1 ? (i ? "\n" : "") : "\n[...]\n"}${lines[i]}`;
    last = i;
  }
  return out;
}
