import { describe, expect, it } from "vitest";
import * as repo from "@/lib/db/repo";
import { rescoreRun } from "@/lib/pipeline";
import { rescoreFixture } from "./fixtures/rescore";

describe("rescore evidence reads", () => {
  it("reuses unchanged evidence through the full default batch without retaining a stale estimate", async () => {
    const f = await rescoreFixture(12);
    try {
      f.queries.evidence = 0;
      await rescoreRun(f.db, f.runId, f.thesis);
      const reads = f.queries.evidence;
      const view = await repo.runView(f.db, f.runId);
      expect(view?.companies.map((c) => c.result_group)).toEqual(["needs_checking", ...Array(11).fill("confirmed")]);
      expect(view?.financial).toHaveLength(11);
      expect(view?.financial.every((r) => r.source_type !== "our_calculation")).toBe(true);
      expect(reads).toBe(3); // pages, facts, financial facts: once for the whole batch
    } finally {
      await f.close();
    }
  }, 15_000);

  it("reloads the merge survivor so moved source pages and facts affect its result", async () => {
    const f = await rescoreFixture(3, true);
    try {
      f.queries.evidence = 0;
      await rescoreRun(f.db, f.runId, f.thesis);
      const reads = f.queries.evidence;
      const view = await repo.runView(f.db, f.runId);
      expect(view?.companies.map((c) => [c.status, c.result_group])).toEqual([
        ["done", "confirmed"], ["skipped", null], ["done", "needs_checking"],
      ]);
      expect(view?.financial).toHaveLength(1);
      expect(view?.financial[0]).toMatchObject({
        company_id: f.ids[0],
        page_id: "fixture-page-1",
        source_type: "news_report",
        verification_status: "source_states",
      });
      expect(reads).toBe(6); // the batch, then the merge survivor again
    } finally {
      await f.close();
    }
  }, 15_000);
});
