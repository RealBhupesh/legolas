import { isMarket, marketDef, type Trade } from "./market/markets";

/**
 * First letters to owners. Client-safe. Written from public records only, and nothing is sent from
 * here: people read the draft, change it and send it from their own mailbox.
 */
export const CHANNELS = ["email", "letter"] as const;
export type Channel = (typeof CHANNELS)[number];
export const OUTCOMES = ["replied", "declined"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface OutreachRow {
  id: string;
  channel: Channel;
  to_name: string | null;
  subject: string;
  body: string;
  sent_at: string;
  sent_by: string;
  outcome: Outcome | null;
  outcome_at: string | null;
}

const WORK: Record<Trade, string> = { hvac: "heating and cooling", electrical: "electrical", plumbing: "plumbing", roofing: "roofing" };

export interface DraftInput {
  company: string;
  city: string | null;
  formed_on: string | null;
  markets: Array<{ market: string; since: string | null }>;
  /** A contact the team entered; without one the letter is addressed to the owner. */
  contact: string | null;
  sender: string;
}

export function draftMessage(d: DraftInput): { subject: string; body: string } {
  const market = d.markets.map((m) => m.market).find(isMarket);
  const def = market ? marketDef(market) : null;
  // A firm licensed in several trades knows which one it is; we don't.
  const trades = new Set(d.markets.map((m) => m.market).filter(isMarket).map((m) => marketDef(m).trade));
  const work = trades.size === 1 ? WORK[[...trades][0]] : trades.size ? "contracting" : null;
  const place = d.city && def ? `${d.city}, ${def.place}` : (d.city ?? def?.place ?? null);
  const since = [d.formed_on, ...d.markets.map((m) => m.since)].filter((x): x is string => !!x).sort()[0]?.slice(0, 4);
  const years = since ? new Date().getUTCFullYear() - Number(since) : 0;
  const found = years >= 5
    ? `I came across ${d.company} in the state's public records, which go back to ${since} for your firm.${years >= 20 ? " That is a long time to keep a business going." : ""}`
    : `I came across ${d.company} in the state's public records.`;
  const body = [
    `Dear ${d.contact?.trim() || `owner of ${d.company}`},`,
    `My name is ${d.sender}. I am looking to buy ${work ? `${/^[aeiou]/.test(work) ? "an" : "a"} ${work} business` : "a business"}${place ? ` around ${place}` : ""}. ${found}`,
    "If you have ever thought about selling, now or in a few years, I would like to hear about the business and what matters to you. A short call would be plenty to start, and anything you tell me stays between us.",
    "If you are not interested, just say so and I will not write again.",
    `Kind regards,\n${d.sender}`,
  ].join("\n\n");
  return { subject: `A question about ${d.company}`, body };
}

export const mailto = (to: string | null, subject: string, body: string) =>
  `mailto:${encodeURIComponent(to ?? "").replace("%40", "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\n/g, "\r\n"))}`;
