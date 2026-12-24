import { hostname } from "node:os";
import { getDb } from "../db";
import { RUNTIME } from "../config";
import { HANDLERS, isJobKind, RetryableJobError } from "./handlers";
import { scheduleWeekly } from "../weekly";
import { claim, complete, enqueue, extendLease, fail, heartbeat, type Job } from "./queue";

/**
 * The background worker: claim a job, run it, record the result, repeat. One job at a time per
 * worker (the free Groq tier cannot feed more). Runs either inside the web server process
 * (embedded PGlite allows only one process) or as its own process (`npm run worker`) against
 * a shared Postgres.
 */
export interface WorkerOptions {
  name?: string;
  pollMs?: number;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

const LEASE_MS = Math.max(RUNTIME.batchLeaseMs, RUNTIME.requestDeadlineMs + 60_000);

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });
}

function logLine(event: string, data: Record<string, unknown>) {
  return JSON.stringify({ at: new Date().toISOString(), src: "worker", event, ...data });
}

export async function runOneJob(workerId: string, log: (l: string) => void): Promise<Job | null> {
  const db = await getDb();
  const job = await claim(db, workerId, LEASE_MS);
  if (!job) return null;
  const started = Date.now();
  log(logLine("job.start", { job: job.id, kind: job.kind, run: job.run_id, attempt: job.attempts }));

  if (job.attempts > job.max_attempts) {
    await fail(db, job, workerId, job.last_error ?? "Worker stopped while running this job too many times.", false);
    log(logLine("job.failed", { job: job.id, reason: "attempts exhausted" }));
    return job;
  }
  if (!isJobKind(job.kind)) {
    await fail(db, job, workerId, `Unknown job kind "${job.kind}".`, false);
    log(logLine("job.failed", { job: job.id, reason: "unknown kind" }));
    return job;
  }

  const keepAlive = setInterval(() => extendLease(db, job, workerId, LEASE_MS).catch(() => {}), 60_000);
  try {
    const followUps = await HANDLERS[job.kind](db, job.payload);
    await complete(db, job, workerId);
    for (const f of followUps) {
      await enqueue(db, f.kind, f.payload, {
        runId: job.run_id,
        dedupeKey: job.dedupe_key,
        createdBy: job.created_by,
        delayMs: f.delayMs,
        maxAttempts: f.maxAttempts,
      });
    }
    log(logLine("job.done", { job: job.id, ms: Date.now() - started, followUps: followUps.length }));
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    const status = await fail(db, job, workerId, msg, true);
    log(logLine(status === "failed" ? "job.failed" : "job.retry", { job: job.id, error: msg, ...(e instanceof RetryableJobError ? { retryable: true } : {}) }));
    if (!(e instanceof RetryableJobError)) console.error(e);
  } finally {
    clearInterval(keepAlive);
  }
  return job;
}

export async function runWorker(o: WorkerOptions = {}): Promise<void> {
  const workerId = `${o.name ?? "worker"}-${hostname()}-${process.pid}`;
  const log = o.log ?? ((l: string) => console.log(l));
  const pollMs = o.pollMs ?? 2000;
  let done = 0;
  let lastBeat = 0;
  let lastSchedule = 0;
  log(logLine("worker.start", { worker: workerId }));
  while (!o.signal?.aborted) {
    try {
      if (Date.now() - lastBeat > 15_000) {
        await heartbeat(await getDb(), workerId, done);
        lastBeat = Date.now();
      }
      if (Date.now() - lastSchedule > 5 * 60_000) {
        lastSchedule = Date.now();
        await scheduleWeekly(await getDb());
      }
      const job = await runOneJob(workerId, log);
      if (job) {
        done++;
        continue;
      }
    } catch (e) {
      log(logLine("worker.error", { error: (e as Error)?.message ?? String(e) }));
      await sleep(10_000, o.signal);
    }
    await sleep(pollMs, o.signal);
  }
  log(logLine("worker.stop", { worker: workerId, jobs: done }));
}

const g = globalThis as unknown as { __dealWorker?: AbortController };

/** Start the in-process worker once per server process. */
export function startInlineWorker(): void {
  if (g.__dealWorker) return;
  g.__dealWorker = new AbortController();
  void runWorker({ name: "inline", signal: g.__dealWorker.signal });
}
