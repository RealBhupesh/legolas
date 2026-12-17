/**
 * Parse money figures out of free text.
 *   "$12.5M"          -> 12,500,000 USD
 *   "12.5 million"    -> 12,500,000, currency null (no symbol shown)
 *   "$10-15 million"  -> 10,000,000 .. 15,000,000 USD
 *   "$10M to $15M"    -> 10,000,000 .. 15,000,000 USD
 * A bare number with neither a currency marker nor a scale word is not money.
 */

export interface MoneyFigure {
  low: number;
  high: number;
  /** ISO code, or null when the text shows no currency marker. */
  currency: string | null;
  original_text: string;
}

const SCALE: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  mm: 1e6,
  mn: 1e6,
  mil: 1e6,
  million: 1e6,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
};

const CURRENCY_PREFIX: Array<[RegExp, string]> = [
  [/^us\s?\$$/i, "USD"],
  [/^usd$/i, "USD"],
  [/^c\s?\$$|^ca\s?\$$|^cad$/i, "CAD"],
  [/^a\s?\$$|^aud$/i, "AUD"],
  [/^\$$/, "USD"],
  [/^€$|^eur$/i, "EUR"],
  [/^£$|^gbp$/i, "GBP"],
];

function currencyFrom(token: string | undefined): string | null {
  if (!token) return null;
  const t = token.trim();
  for (const [re, code] of CURRENCY_PREFIX) if (re.test(t)) return code;
  return null;
}

const CUR = String.raw`(US\s?\$|C\s?\$|CA\s?\$|A\s?\$|USD\s?|CAD\s?|AUD\s?|EUR\s?|GBP\s?|\$|€|£)`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;
const UNIT = String.raw`(thousand|million|billion|mil|mm|mn|bn|k|m|b)\b`;
const SEP = String.raw`\s*(?:-|to|and|–|—)\s*`;

// Spaced ASCII hyphens are ambiguous; capture them to abstain rather than silently drop the sign.
const SIGN = String.raw`(-\s*|−\s*)?`;
const MARKED_AMOUNT = String.raw`(?:${CUR}\s?[-−]?\s?${NUM}(?:\s?${UNIT})?|${NUM}\s?${UNIT})`;
const ENDS_MARKED_AMOUNT = new RegExp(String.raw`${MARKED_AMOUNT}\s*$`, "i");
const BEGINS_MARKED_AMOUNT = new RegExp(String.raw`^\s*[-−]?\s*${MARKED_AMOUNT}`, "i");

/** En/em dashes normalize like hyphens within ranges, not like minus before an amount. */
export function normalizeMoneyDashContext(text: string): string {
  return text.replace(/−\s*/g, "-").replace(/[–—]/g, (_, at: number, original: string) => {
    const before = original.slice(Math.max(0, at - 80), at);
    const after = original.slice(at + 1, at + 81);
    return BEGINS_MARKED_AMOUNT.test(after) && !ENDS_MARKED_AMOUNT.test(before) ? " : " : "-";
  });
}
const FIGURE_RE = new RegExp(
  String.raw`${SIGN}${CUR}?\s?${SIGN}${NUM}\s?(?:${UNIT})?(?:${SEP}${SIGN}${CUR}?\s?${SIGN}${NUM}\s?(?:${UNIT})?)?`,
  "gi",
);

function toNumber(s: string): number {
  return Number(s.replace(/,/g, ""));
}

export function parseMoney(text: string): MoneyFigure[] {
  const out: MoneyFigure[] = [];
  const normalized = text
    .replace(/\u00A0/g, " ")
    // Scraped text often loses the space after a scale letter: "$745Mper year" -> "$745M per year".
    .replace(/(\d)([KMB])(?=[a-z])/g, "$1$2 ");
  for (const m of normalized.matchAll(FIGURE_RE)) {
    const [whole, lead1, cur1, sign1, n1, u1, lead2, cur2, sign2, n2, u2] = m;
    if ((lead1 && sign1) || (lead2 && sign2)) continue;
    if ([lead1, sign1, lead2, sign2].some((sign) => /^-\s+$/.test(sign ?? ""))) continue;
    const negative1 = Boolean(lead1 || sign1);
    const negative2 = Boolean(lead2 || sign2);
    // Bare parentheses can mean either an accounting loss or an ordinary aside.
    const end = m.index + whole.length;
    if (!negative1 && !negative2 && /\(\s*$/.test(normalized.slice(0, m.index)) && /^\s*\)/.test(normalized.slice(end))) continue;
    const currency = currencyFrom(cur1) ?? currencyFrom(cur2);
    const unit1 = u1?.toLowerCase();
    const unit2 = u2?.toLowerCase();
    const hasMarker = Boolean(currency || unit1 || unit2);
    if (!hasMarker) continue;
    // A bare year like "2019" with only a trailing "m" from something else is filtered by \b.
    const scale2 = unit2 ? SCALE[unit2] : undefined;
    const scale1 = unit1 ? SCALE[unit1] : scale2; // "$10-15 million": first number borrows the unit
    const a = (negative1 ? -1 : 1) * toNumber(n1) * (scale1 ?? 1);
    if (n2 !== undefined) {
      const b = (negative2 ? -1 : 1) * toNumber(n2) * (scale2 ?? scale1 ?? 1);
      // A range only makes sense when it is ascending; otherwise treat as two figures.
      if (b >= a) {
        out.push({ low: a, high: b, currency, original_text: whole.trim() });
        continue;
      }
      out.push({ low: a, high: a, currency, original_text: whole.trim() });
      out.push({ low: b, high: b, currency: currencyFrom(cur2) ?? currency, original_text: whole.trim() });
      continue;
    }
    if (!unit1 && !currency) continue;
    out.push({ low: a, high: a, currency, original_text: whole.trim() });
  }
  return out;
}

/** Equal within rounding: 1% relative, or 0.5 of the smallest stated unit. */
export function approxEqual(a: number, b: number): boolean {
  if (a === b) return true;
  const tol = Math.max(Math.abs(a), Math.abs(b)) * 0.01;
  return Math.abs(a - b) <= tol;
}

/** True when some figure in the quote matches the claimed low/high. */
export function quoteSupportsValue(quote: string, low: number, high: number): boolean {
  return parseMoney(quote).some((f) => approxEqual(f.low, low) && approxEqual(f.high, high));
}

export function formatMoney(n: number, currency = "USD"): string {
  const sym = currency === "USD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : "";
  const suffix = sym ? "" : ` ${currency}`;
  const abs = Math.abs(n);
  let s: string;
  if (abs >= 1e9) s = `${+(n / 1e9).toFixed(2)}B`;
  else if (abs >= 1e6) s = `${+(n / 1e6).toFixed(2)}M`;
  else if (abs >= 1e3) s = `${+(n / 1e3).toFixed(1)}K`;
  else s = `${n}`;
  return `${sym}${s}${suffix}`;
}

export function formatRange(low: number, high: number, currency = "USD"): string {
  return low === high ? formatMoney(low, currency) : `${formatMoney(low, currency)}–${formatMoney(high, currency)}`;
}
