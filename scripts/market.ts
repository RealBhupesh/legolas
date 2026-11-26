import { parseArgs } from "node:util";
import { getDb } from "../lib/db";
import { HANDLERS } from "../lib/jobs/handlers";

/**
 * Run the Texas HVAC market jobs from the command line (same code as the background jobs):
 *   npm run market -- --import                 # free: licenses + registry
 *   npm run market -- --websites 50            # one paid search per company (~$0.008 each)
 *   npm run market -- --ppp                    # free: streams SBA PPP files (~5 GB), then sizes
 *   npm run market -- --sizes                  # free: re-link stored loans, recompute size estimates
 * With the embedded database, stop the web server first (only one process can open it).
 */
const { values } = parseArgs({
  options: {
    import: { type: "boolean", default: false },
    websites: { type: "string" },
    ppp: { type: "boolean", default: false },
    sizes: { type: "boolean", default: false },
  },
});
if (!values.import && !values.websites && !values.ppp && !values.sizes) {
  console.error("Usage: npm run market -- [--import] [--websites N] [--ppp] [--sizes]");
  process.exit(1);
}
const db = await getDb();
const started = Date.now();
if (values.import) await HANDLERS["market.import_tx_hvac"](db, {});
if (values.websites) await HANDLERS["market.find_websites"](db, { limit: Number(values.websites) });
if (values.ppp) await HANDLERS["market.import_ppp"](db, {});
if (values.ppp || values.sizes || values.import) await HANDLERS["market.estimate_sizes"](db, { relinked: values.ppp });
console.log(`done in ${Math.round((Date.now() - started) / 1000)}s`);
process.exit(0);
