import { parseArgs } from "node:util";
import { getDb } from "../lib/db";
import { HANDLERS } from "../lib/jobs/handlers";

/**
 * Run the Texas HVAC market jobs from the command line (same code as the background jobs):
 *   npm run market -- --import                 # free: licenses + registry
 *   npm run market -- --websites 50            # one paid search per company (~$0.008 each)
 * With the embedded database, stop the web server first (only one process can open it).
 */
const { values } = parseArgs({ options: { import: { type: "boolean", default: false }, websites: { type: "string" } } });
if (!values.import && !values.websites) {
  console.error("Usage: npm run market -- [--import] [--websites N]");
  process.exit(1);
}
const db = await getDb();
const started = Date.now();
if (values.import) await HANDLERS["market.import_tx_hvac"](db, {});
if (values.websites) await HANDLERS["market.find_websites"](db, { limit: Number(values.websites) });
console.log(`done in ${Math.round((Date.now() - started) / 1000)}s`);
process.exit(0);
