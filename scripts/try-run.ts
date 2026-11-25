/**
 * Run one thesis batch from the CLI: parse, discover, then gather/extract/verify/score the
 * first 3 companies under a 240-second deadline. Every call is logged to api_usage.
 *
 *   npm run try-run -- "US HVAC businesses, $2M to $10M EBITDA"
 *
 * Uses the same database as the app (DATABASE_URL, or ./.data/pglite). Stop `next dev`
 * first when using PGlite, since only one process can open it.
 */
import { writeFileSync } from "node:fs";
import { parseThesis } from "../lib/ai/stages";
import { getDb } from "../lib/db";
import * as repo from "../lib/db/repo";
import { continueRun, startRun } from "../lib/pipeline";
import { RUNTIME } from "../lib/config";

const thesis = process.argv.slice(2).join(" ") || "US HVAC businesses, $2M to $10M EBITDA";

async function main() {
  const db = await getDb();
  const t0 = Date.now();
  const criteria = await parseThesis(
    { runId: null, deadline: Date.now() + 30_000, usage: repo.usageStore(db), log: console.log },
    thesis,
  );
  console.log("criteria:", JSON.stringify(criteria, null, 2));
  const { runId, outcome } = await startRun(db, "cli", thesis, criteria);
  console.log("discovery:", outcome);
  if (outcome.pending > 0) {
    const t1 = Date.now();
    const batch = await continueRun(db, runId);
    const secs = (Date.now() - t1) / 1000;
    console.log(`batch: ${JSON.stringify(batch)} in ${secs.toFixed(1)}s (deadline ${RUNTIME.requestDeadlineMs / 1000}s)`);
  }
  const view = await repo.runView(db, runId);
  writeFileSync("try-run-output.json", JSON.stringify(view, null, 2));
  for (const c of view!.companies as Array<Record<string, unknown>>) {
    console.log(`${c.result_group ?? c.status}\t${c.score ?? "-"}\t${c.display_name}\t${c.primary_domain ?? ""}`);
  }
  console.log("cost:", view!.cost, `total wall time ${((Date.now() - t0) / 1000).toFixed(1)}s; wrote try-run-output.json`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
