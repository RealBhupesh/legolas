/** Offline benchmark of the production rescore entry point. node --import tsx scripts/bench-rescore.ts */
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import * as repo from "../lib/db/repo";
import { rescoreRun } from "../lib/pipeline";
import { rescoreFixture } from "../tests/fixtures/rescore";

async function main() {
  const f = await rescoreFixture(12);
  const runs: number[] = [];
  try {
    for (let i = 0; i < 13; i++) {
      f.queries.evidence = f.queries.total = 0;
      const start = performance.now();
      await rescoreRun(f.db, f.runId, f.thesis);
      const ms = performance.now() - start;
      if (i >= 2) runs.push(ms);
    }
    const queries = { ...f.queries };
    const view = await repo.runView(f.db, f.runId);
    if (!view) throw new Error("Synthetic run missing");
    const results = {
      companies: view.companies.map((c) => [c.status, c.result_group, c.score, c.score_parts, c.flags, c.missing, c.group_reason]),
      financial: view.financial.map((r) => [r.page_id, r.verification_status, r.verification_reason, r.source_type, r.conflict, r.stale]).sort(),
    };
    const digest = createHash("sha256").update(JSON.stringify(results)).digest("hex");
    runs.sort((a, b) => a - b);
    console.log(JSON.stringify({ companies: view.companies.length, samples: runs.length,
      median_ms: +runs[Math.floor(runs.length / 2)].toFixed(2), queries, result_sha256: digest }));
  } finally {
    await f.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
