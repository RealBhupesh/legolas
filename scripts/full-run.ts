/**
 * Run one thesis end to end from the CLI: parse, discover, then every Continue batch until
 * no candidates remain or a limit stops the run. Writes run-<id>.json.
 *
 *   npm run full-run -- "Texas commercial landscaping, $5M-20M revenue"
 */
import { writeFileSync } from "node:fs";
import { parseThesis } from "../lib/ai/stages";
import { getDb } from "../lib/db";
import * as repo from "../lib/db/repo";
import { continueRun, startRun } from "../lib/pipeline";

const thesis = process.argv.slice(2).join(" ");
if (!thesis) throw new Error("usage: npm run full-run -- \"<thesis>\"");

const db = await getDb();
const t0 = Date.now();
const criteria = await parseThesis({ runId: null, deadline: Date.now() + 30_000, usage: repo.usageStore(db) }, thesis);
console.log("criteria:", JSON.stringify({ metric: criteria.size_metric, min: criteria.size_min, max: criteria.size_max, geo: criteria.geography, geoRequired: criteria.geography_required, keywords: criteria.industry_keywords }));
const { runId, outcome } = await startRun(db, "cli", thesis, criteria);
console.log("discovery:", JSON.stringify(outcome));
for (let i = 0; i < 6 && (await repo.pendingCount(db, runId)) > 0; i++) {
  const t = Date.now();
  const o = await continueRun(db, runId);
  console.log(`batch ${i + 1}: ${JSON.stringify(o)} in ${((Date.now() - t) / 1000).toFixed(0)}s`);
  if (o.status !== "running" && o.status !== "complete") break;
}
const v = await repo.runView(db, runId);
writeFileSync(`run-${runId}.json`, JSON.stringify(v, null, 2));
console.log("\nlog:\n" + v!.run.log.map((l) => "  " + l.line).filter((l) => /searched|candidate|failed|Stopped|no candidate/.test(l)).join("\n"));
for (const c of v!.companies as any[]) console.log(`${c.result_group ?? c.status}\t${c.score ?? "-"}\t${c.display_name}\t${c.primary_domain ?? ""}\t${c.hq_state ?? ""}\t${(c.flags ?? []).join("; ")}${c.error ? " ERR " + c.error : ""}`);
console.log("cost:", JSON.stringify(v!.cost), `wall ${((Date.now() - t0) / 1000).toFixed(0)}s run=${runId}`);
process.exit(0);
