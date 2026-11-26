import { newId, type Db } from "../db";

/**
 * A small Postgres job queue. Workers claim one job at a time with FOR UPDATE SKIP LOCKED, so
 * any number of worker processes can share one database without taking the same job. A
 * claimed job holds a lease; if its worker dies, the lease expires and another worker
 * reclaims it. A dedupe_key allows at most one queued-or-running job per key (one per run).
 */
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface Job {
  id: string;
  kind: string;
  run_id: string | null;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  dedupe_key: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface EnqueueOptions {
  runId?: string | null;
  dedupeKey?: string | null;
  createdBy?: string | null;
  delayMs?: number;
  maxAttempts?: number;
}

/** Returns the new job, or null when an active job with the same dedupe key already exists. */
export async function enqueue(db: Db, kind: string, payload: Record<string, unknown>, o: EnqueueOptions = {}): Promise<Job | null> {
  const r = await db.query<Job>(
    `INSERT INTO jobs (id, kind, run_id, payload, dedupe_key, created_by, run_after, max_attempts)
     VALUES ($1,$2,$3,$4,$5,$6, now() + ($7::int * interval '1 millisecond'), $8)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued','running') DO NOTHING
     RETURNING *`,
    [newId("j_"), kind, o.runId ?? null, JSON.stringify(payload), o.dedupeKey ?? null, o.createdBy ?? null, o.delayMs ?? 0, o.maxAttempts ?? 3],
  );
  return r.rows[0] ?? null;
}

export async function claim(db: Db, workerId: string, leaseMs: number): Promise<Job | null> {
  const r = await db.query<Job>(
    `UPDATE jobs SET status='running', attempts=attempts+1, locked_by=$1,
            locked_until = now() + ($2::int * interval '1 millisecond'), updated_at=now()
     WHERE id = (
       SELECT id FROM jobs
       WHERE (status='queued' AND run_after <= now()) OR (status='running' AND locked_until < now())
       ORDER BY run_after, created_at
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     RETURNING *`,
    [workerId, leaseMs],
  );
  return r.rows[0] ?? null;
}

/** Only the worker that holds the lease can finish the job. */
export async function complete(db: Db, job: Job, workerId: string): Promise<void> {
  await db.query(
    `UPDATE jobs SET status='done', locked_until=NULL, finished_at=now(), updated_at=now() WHERE id=$1 AND locked_by=$2`,
    [job.id, workerId],
  );
}

/** Retries with backoff until max_attempts, then marks the job failed. */
export async function fail(db: Db, job: Job, workerId: string, error: string, retryable = true): Promise<JobStatus> {
  const final = !retryable || job.attempts >= job.max_attempts;
  const backoffMs = Math.min(10 * 60_000, 15_000 * 2 ** Math.max(0, job.attempts - 1));
  await db.query(
    `UPDATE jobs SET status=$3, last_error=$4, locked_until=NULL, updated_at=now(),
            run_after = CASE WHEN $3='queued' THEN now() + ($5::int * interval '1 millisecond') ELSE run_after END,
            finished_at = CASE WHEN $3='failed' THEN now() ELSE NULL END
     WHERE id=$1 AND locked_by=$2`,
    [job.id, workerId, final ? "failed" : "queued", error.slice(0, 2000), backoffMs],
  );
  return final ? "failed" : "queued";
}

export async function extendLease(db: Db, job: Job, workerId: string, leaseMs: number): Promise<void> {
  await db.query(
    `UPDATE jobs SET locked_until = now() + ($3::int * interval '1 millisecond'), updated_at=now() WHERE id=$1 AND locked_by=$2 AND status='running'`,
    [job.id, workerId, leaseMs],
  );
}

export async function activeJobForRun(db: Db, runId: string): Promise<Job | null> {
  const r = await db.query<Job>(
    `SELECT * FROM jobs WHERE run_id=$1 AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`,
    [runId],
  );
  return r.rows[0] ?? null;
}

export async function lastJobForRun(db: Db, runId: string): Promise<Job | null> {
  const r = await db.query<Job>(`SELECT * FROM jobs WHERE run_id=$1 ORDER BY created_at DESC LIMIT 1`, [runId]);
  return r.rows[0] ?? null;
}

export async function cancelRunJobs(db: Db, runId: string): Promise<number> {
  const r = await db.query(
    `UPDATE jobs SET status='cancelled', finished_at=now(), updated_at=now() WHERE run_id=$1 AND status='queued' RETURNING id`,
    [runId],
  );
  return r.rows.length;
}

export async function heartbeat(db: Db, workerId: string, jobsDone: number): Promise<void> {
  await db.query(
    `INSERT INTO worker_heartbeats (worker_id, seen_at, jobs_done) VALUES ($1, now(), $2)
     ON CONFLICT (worker_id) DO UPDATE SET seen_at=now(), jobs_done=$2`,
    [workerId, jobsDone],
  );
}

export async function queueHealth(db: Db) {
  const counts = await db.query<{ status: string; n: number }>(
    `SELECT status, COUNT(*)::int AS n FROM jobs WHERE status IN ('queued','running') OR finished_at > now() - interval '1 day' GROUP BY status`,
  );
  const worker = await db.query<{ seconds: number | null; workers: number }>(
    `SELECT EXTRACT(EPOCH FROM (now() - MAX(seen_at)))::float AS seconds,
            COUNT(*) FILTER (WHERE seen_at > now() - interval '2 minutes')::int AS workers
     FROM worker_heartbeats`,
  );
  const by = Object.fromEntries(counts.rows.map((r) => [r.status, Number(r.n)]));
  const w = worker.rows[0];
  return {
    queued: by.queued ?? 0,
    running: by.running ?? 0,
    done_24h: by.done ?? 0,
    failed_24h: by.failed ?? 0,
    worker_last_seen_s: w?.seconds == null ? null : Math.round(Number(w.seconds)),
    live_workers: Number(w?.workers ?? 0),
  };
}

export async function recentFailedJobs(db: Db, limit = 20) {
  const r = await db.query(
    `SELECT id, kind, run_id, attempts, last_error, finished_at FROM jobs WHERE status='failed' ORDER BY finished_at DESC NULLS LAST LIMIT $1`,
    [limit],
  );
  return r.rows;
}
