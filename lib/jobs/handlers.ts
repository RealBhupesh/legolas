import type { Db } from "../db";
import * as repo from "../db/repo";
import { importTexasHvac } from "../market/import";
import { importPpp, relinkPpp } from "../market/ppp";
import { refreshSignals } from "../market/signals";
import { computeSizeEstimates } from "../market/size";
import { findWebsite, nextCompaniesNeedingWebsite, saveWebsiteDecision, type WebsiteDecision } from "../market/websites";
import { LimitError } from "../limits";
import { mapPool } from "../pool";
import { audit } from "../users";
import { deliverDigest, storeDigest } from "../weekly";
import { continueRun, discoverMore, type BatchOutcome } from "../pipeline";

/**
 * What each job kind does. A handler returns follow-up jobs instead of enqueueing them itself:
 * the worker marks the current job done first, so the follow-up can reuse the run's dedupe
 * key (one active job per run).
 */
export interface FollowUp {
  kind: JobKind;
  payload: Record<string, unknown>;
  delayMs?: number;
  maxAttempts?: number;
}

export type JobKind =
  | "run.discover"
  | "run.step"
  | "market.import_tx_hvac"
  | "market.find_websites"
  | "market.import_ppp"
  | "market.estimate_sizes"
  | "market.signals"
  | "market.weekly_refresh"
  | "weekly.send";

export class RetryableJobError extends Error {}

function runIdOf(payload: Record<string, unknown>): string {
  const id = payload.runId;
  if (typeof id !== "string" || !id) throw new Error("job payload has no runId");
  return id;
}

/** Keep going while companies are pending and the run has not hit a limit or failed. */
function nextStep(runId: string, o: BatchOutcome): FollowUp[] {
  return o.pending > 0 && (o.status === "running" || o.status === "partial") ? [{ kind: "run.step", payload: { runId } }] : [];
}

/** A user pressed Stop while this batch ran: finish the batch, queue nothing more. */
async function honorStop(db: Db, runId: string, followUps: FollowUp[]): Promise<FollowUp[]> {
  const run = await repo.getRun(db, runId);
  if (!run?.stop_requested) return followUps;
  if (followUps.length) await repo.setRunStatus(db, runId, "partial", "Stopped by a user. Use Continue to resume.");
  return [];
}

async function withRunLease<T>(db: Db, runId: string, fn: () => Promise<T>): Promise<T> {
  if (!(await repo.claimBatch(db, runId))) throw new RetryableJobError("Another batch holds this run's lease; retrying shortly.");
  try {
    return await fn();
  } finally {
    await repo.releaseBatch(db, runId);
  }
}

const log = (line: string) => console.log(JSON.stringify({ at: new Date().toISOString(), src: "market", line }));

export const HANDLERS: Record<JobKind, (db: Db, payload: Record<string, unknown>) => Promise<FollowUp[]>> = {
  /** Load every current Texas A/C contractor license and join the Comptroller registry. */
  async "market.import_tx_hvac"(db) {
    const stats = await importTexasHvac(db, log);
    await audit(db, null, "market.import", { type: "market", id: "tx-hvac" }, { ...stats });
    // New or renamed companies: re-link stored PPP loans and refresh size estimates.
    return [{ kind: "market.estimate_sizes", payload: {} }];
  },

  /**
   * Stream SBA's public PPP loan files (about 5 GB, 13 files), keep Texas HVAC loans, link them
   * to companies and refresh size estimates. Only the kept loans are stored.
   */
  async "market.import_ppp"(db) {
    const stats = await importPpp(db, log);
    await audit(db, null, "market.import_ppp", { type: "market", id: "tx-hvac" }, { ...stats });
    return [{ kind: "market.estimate_sizes", payload: { relinked: true } }];
  },

  /** Re-link stored PPP loans (free, no download) and recompute every size estimate. */
  async "market.estimate_sizes"(db, payload) {
    if (!payload.relinked) await relinkPpp(db, log);
    const stats = await computeSizeEstimates(db, log);
    await audit(db, null, "market.estimate_sizes", { type: "market", id: "tx-hvac" }, { ...stats, model: stats.model ? { ...stats.model } : null });
    await refreshSignals(db);
    return [];
  },

  /** Work out every company's sale signals from records already stored. Free, under a second. */
  async "market.signals"(db) {
    await refreshSignals(db);
    return [];
  },

  /**
   * Monday's refresh, then this week's update. The update goes out even when the state's portal
   * is down, and says that its records are older.
   */
  async "market.weekly_refresh"(db, payload) {
    let error: string | null = null;
    try {
      await HANDLERS["market.import_tx_hvac"](db, {});
    } catch (e) {
      error = ((e as Error)?.message ?? String(e)).slice(0, 300);
      log(`weekly refresh failed: ${error}`);
    }
    await HANDLERS["market.estimate_sizes"](db, {});
    // Enough retries to outlast about an hour of Slack or mail trouble.
    return [{ kind: "weekly.send", payload: { slot: payload.slot, error }, maxAttempts: 10 }];
  },

  async "weekly.send"(db, payload) {
    const digest = await storeDigest(db, String(payload.slot), typeof payload.error === "string" ? payload.error : null);
    await deliverDigest(db, digest);
    return [];
  },

  /**
   * Look for websites for the next companies without one. Stops early, without failing the job,
   * when a spend or search limit is reached: the remaining companies stay unchecked.
   */
  async "market.find_websites"(db, payload) {
    const limit = Math.max(1, Math.min(200, Number(payload.limit) || 25));
    const companies = await nextCompaniesNeedingWebsite(db, limit);
    let found = 0;
    let checked = 0;
    let limited = false;
    // Look up four at a time, but save one at a time: saving notes when another company already has the site.
    let saving = Promise.resolve();
    const save = (id: string, d: WebsiteDecision) => (saving = saving.then(() => saveWebsiteDecision(db, id, d)));
    await mapPool(companies, 4, async (c) => {
      if (limited) return;
      const ctx = { runId: null, deadline: Date.now() + 90_000, usage: repo.usageStore(db), log };
      let d: WebsiteDecision;
      try {
        d = await findWebsite(ctx, db, c);
      } catch (e) {
        if (e instanceof LimitError) {
          if (!limited) log(`website search stopped by a limit: ${e.message}`);
          limited = true;
          return;
        }
        // One bad page must not stop the batch: record the error on that company and move on.
        const msg = ((e as Error)?.message ?? String(e)).slice(0, 300);
        log(`website search error for ${c.display_name}: ${msg}`);
        d = { url: null, basis: `error: ${msg}`, tried: [], query: "" };
      }
      await save(c.id, d);
      checked++;
      if (d.url) found++;
    });
    await audit(db, null, "market.find_websites", { type: "market", id: "tx-hvac" }, { checked, found, asked: limit });
    return [];
  },

  /** Search for candidates (first round, or "find more" after all candidates are checked). */
  async "run.discover"(db, payload) {
    const runId = runIdOf(payload);
    if (!(await repo.getRun(db, runId))) return [];
    const outcome = await withRunLease(db, runId, () => discoverMore(db, runId));
    return honorStop(db, runId, nextStep(runId, outcome));
  },

  /** Gather, extract, verify and score the next batch of pending companies. */
  async "run.step"(db, payload) {
    const runId = runIdOf(payload);
    if (!(await repo.getRun(db, runId))) return [];
    if ((await repo.pendingCount(db, runId)) === 0) return [];
    const outcome = await withRunLease(db, runId, () => continueRun(db, runId));
    // Checked pages can show who owns a company, which changes its sale signals.
    await refreshSignals(db);
    return honorStop(db, runId, nextStep(runId, outcome));
  },
};

export function isJobKind(k: string): k is JobKind {
  return k in HANDLERS;
}
