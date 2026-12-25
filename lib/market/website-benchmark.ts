import type { MarketId } from "./markets";
import { judgeHomepage } from "./websites";

export interface WebsiteCase {
  market: MarketId;
  company: { name: string; county: string | null; city: string | null; phone: string | null; licenses: string[] };
  url: string;
  belongs: boolean;
  evidence: string;
  text: string;
}
export interface Score {
  right: number;
  wrong: WebsiteCase[];
  missed: WebsiteCase[];
  /** Of the websites it accepted, the share that are the company's. */
  precision: number;
  /** Of the companies' own websites, the share it accepted. */
  recall: number;
}

/** Score the website rule. Without `numbers` it sees names and places only, which is how it judges a page that prints none. */
export function scoreWebsites(cases: WebsiteCase[], numbers: boolean): Score {
  const accepted = (c: WebsiteCase) =>
    judgeHomepage(
      c.text,
      c.url,
      { display_name: c.company.name, county: c.company.county, hq_city: c.company.city, phone: numbers ? c.company.phone : null, licenses: numbers ? c.company.licenses : [] },
      c.market,
    ).ok;
  const wrong = cases.filter((c) => !c.belongs && accepted(c));
  const missed = cases.filter((c) => c.belongs && !accepted(c));
  const own = cases.filter((c) => c.belongs).length;
  const right = own - missed.length;
  return { right, wrong, missed, precision: right / (right + wrong.length), recall: right / own };
}
