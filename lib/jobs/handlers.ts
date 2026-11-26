import type { Db } from "../db";
import * as repo from "../db/repo";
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
}

export type JobKind = "run.discover" | "run.step";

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

export const HANDLERS: Record<JobKind, (db: Db, payload: Record<string, unknown>) => Promise<FollowUp[]>> = {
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
    return honorStop(db, runId, nextStep(runId, outcome));
  },
};

export function isJobKind(k: string): k is JobKind {
  return k in HANDLERS;
}
