import { APP_NAME } from "../brand";
import { holderName } from "../events";

const usd = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}k`);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The note left on a company in the CRM: what public records say, and that the size is an estimate. Null when there is nothing to say. */
export function companyNote(c: { revenue_low: number | null; revenue_high: number | null; signals: Array<{ text: string }> | null; holders: string[] | null }): string | null {
  const lines = [
    c.revenue_low !== null && c.revenue_high !== null && `Estimated revenue ${usd(c.revenue_low)} to ${usd(c.revenue_high)}. This is an estimate from public loan records, not a reported figure.`,
    c.holders?.length && `License held by ${c.holders.map(holderName).join(", ")}.`,
    c.signals?.length && `Signs an owner may be open to a sale: ${c.signals.map((s) => s.text).join("; ")}.`,
  ].filter((x): x is string => !!x);
  return lines.length ? `<p>From ${APP_NAME}</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}` : null;
}
