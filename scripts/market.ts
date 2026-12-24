import { parseArgs } from "node:util";
import { getDb } from "../lib/db";
import { HANDLERS } from "../lib/jobs/handlers";
import { isMarket, MARKET_IDS } from "../lib/market/markets";

/**
 * Run the market jobs from the command line (same code as the background jobs):
 *   npm run market -- --import tx-hvac         # free: licenses + registry (or tx-electrical, wa-hvac, wa-electrical, all)
 *   npm run market -- --websites 50 --market tx-hvac  # one paid search per company (~$0.008 each)
 *   npm run market -- --ppp                    # free: streams SBA PPP files (~5 GB), then sizes
 *   npm run market -- --sizes                  # free: re-link stored loans, recompute size estimates
 * With the embedded database, stop the web server first (only one process can open it).
 */
const { values } = parseArgs({
  options: {
    import: { type: "string" },
    market: { type: "string", default: "tx-hvac" },
    websites: { type: "string" },
    ppp: { type: "boolean", default: false },
    sizes: { type: "boolean", default: false },
  },
});
if (!values.import && !values.websites && !values.ppp && !values.sizes) {
  console.error("Usage: npm run market -- [--import MARKET|all] [--websites N --market MARKET] [--ppp] [--sizes]");
  process.exit(1);
}
const imports = values.import === "all" ? MARKET_IDS : values.import ? [values.import] : [];
const unknown = [...imports, values.market].find((m) => !isMarket(m));
if (unknown) {
  console.error(`Unknown market "${unknown}". Choose from: ${MARKET_IDS.join(", ")}`);
  process.exit(1);
}
const db = await getDb();
const started = Date.now();
for (const market of imports) await HANDLERS["market.import"](db, { market });
if (values.websites) await HANDLERS["market.find_websites"](db, { limit: Number(values.websites), market: values.market });
if (values.ppp) await HANDLERS["market.import_ppp"](db, {});
if (values.ppp || values.sizes || values.import) await HANDLERS["market.estimate_sizes"](db, { relinked: values.ppp });
console.log(`done in ${Math.round((Date.now() - started) / 1000)}s`);
process.exit(0);
