/** Score the website matching rule on real, labelled homepages: npm run bench:accuracy (see benchmark/README.md). */
import { readFileSync } from "node:fs";
import { scoreWebsites, type WebsiteCase } from "../lib/market/website-benchmark";

const cases = JSON.parse(readFileSync("benchmark/websites.json", "utf8")) as WebsiteCase[];
const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
for (const [label, numbers] of [["names and places only", false], ["with license and phone numbers", true]] as const) {
  const s = scoreWebsites(cases, numbers);
  console.log(`\n${label}: ${pct(s.precision)} of accepted sites are right, ${pct(s.recall)} of the companies' own sites found`);
  for (const c of s.wrong) console.log(`  wrong   ${c.company.name}  ${c.url}  (${c.evidence})`);
  for (const c of s.missed) console.log(`  missed  ${c.company.name}  ${c.url}`);
}
