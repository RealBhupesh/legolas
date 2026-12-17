import { normalizeForMatch } from "./text";

export interface PeriodEvidence {
  fiscal_year: number | null;
  as_of_date: string | null;
}

const YEAR_CUE = /\b(?:fy\s*|fiscal(?: year)?\s+|(?:in|for|during)\s+)((?:19|20)\d{2})\b(?![-.]\d)/g;
const DATE_CUE = /\b(?:as of|ended|ending|through)\s+((?:19|20)\d{2}-\d{2}-\d{2}|[a-z]{3,9} \d{1,2},? (?:19|20)\d{2}|\d{1,2} [a-z]{3,9} (?:19|20)\d{2})\b/g;
const MONTHS = "january february march april may june july august september october november december".split(" ");

function isoDate(text: string): string | null {
  let iso = text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const md = /^(\w+) (\d{1,2}),? (\d{4})$/.exec(text);
    const dm = /^(\d{1,2}) (\w+) (\d{4})$/.exec(text);
    if (!md && !dm) return null;
    const monthName = md?.[1] ?? dm?.[2];
    const month = MONTHS.findIndex((m) => m === monthName || m.slice(0, 3) === monthName) + 1;
    if (!month) return null;
    const day = (md?.[2] ?? dm?.[1] ?? "").padStart(2, "0");
    iso = (md?.[3] ?? dm?.[3]) + "-" + String(month).padStart(2, "0") + "-" + day;
  }
  const parsed = new Date(iso + "T00:00:00Z");
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

function periodMentions(text: string) {
  const years = new Set(Array.from(text.matchAll(YEAR_CUE), (m) => Number(m[1])));
  const dates = new Set<string>();
  for (const m of text.matchAll(DATE_CUE)) {
    const iso = isoDate(m[1]);
    if (!iso) continue;
    dates.add(iso);
    years.add(Number(iso.slice(0, 4)));
  }
  return { years, dates };
}

/** Keep proposed dates only when the quote or its single-period context substantiates them. */
export function verifyPeriodEvidence(
  quote: string, sentence: string, proposedYear: number | string | null | undefined, proposedDate: string | null | undefined,
): PeriodEvidence {
  const inQuote = periodMentions(normalizeForMatch(quote));
  const evidence = inQuote.years.size ? inQuote : periodMentions(sentence);
  const year = Number(proposedYear);
  const date = proposedDate ? isoDate(proposedDate) : null;
  return {
    fiscal_year: evidence.years.size === 1 && evidence.years.has(year) ? year : null,
    as_of_date: evidence.years.size === 1 && evidence.dates.size === 1 && date && evidence.dates.has(date) ? date : null,
  };
}
