import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { claim, complete, enqueue, fail, queueHealth } from "@/lib/jobs/queue";
import { hashPassword, verifyPassword } from "@/lib/users";

async function memoryDb(): Promise<Db> {
  const pg = new PGlite();
  await pg.waitReady;
  const db: Db = {
    query: async (sql, params) => ({ rows: (await pg.query(sql, params as unknown[])).rows as never[] }),
    exec: async (sql) => void (await pg.exec(sql)),
  };
  await db.exec(SCHEMA_SQL);
  return db;
}

describe("job queue", () => {
  let db: Db;
  beforeEach(async () => {
    db = await memoryDb();
  });

  it("allows one active job per dedupe key, and a new one once the first is done", async () => {
    const a = await enqueue(db, "run.step", { runId: "r1" }, { runId: "r1", dedupeKey: "run:r1" });
    expect(a).not.toBeNull();
    expect(await enqueue(db, "run.step", { runId: "r1" }, { runId: "r1", dedupeKey: "run:r1" })).toBeNull();
    const job = (await claim(db, "w1", 60_000))!;
    expect(job.id).toBe(a!.id);
    expect(await enqueue(db, "run.step", { runId: "r1" }, { runId: "r1", dedupeKey: "run:r1" })).toBeNull();
    await complete(db, job, "w1");
    expect(await enqueue(db, "run.step", { runId: "r1" }, { runId: "r1", dedupeKey: "run:r1" })).not.toBeNull();
  });

  it("never hands the same job to two workers", async () => {
    await enqueue(db, "run.step", { runId: "r1" });
    const first = await claim(db, "w1", 60_000);
    const second = await claim(db, "w2", 60_000);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });

  it("reclaims a job whose worker died, once its lease expires", async () => {
    await enqueue(db, "run.step", { runId: "r1" });
    const job = (await claim(db, "w1", 60_000))!;
    await db.query(`UPDATE jobs SET locked_until = now() - interval '1 second' WHERE id=$1`, [job.id]);
    const again = (await claim(db, "w2", 60_000))!;
    expect(again.id).toBe(job.id);
    expect(again.attempts).toBe(2);
    // The dead worker can no longer finish it.
    await complete(db, job, "w1");
    const row = await db.query<{ status: string }>(`SELECT status FROM jobs WHERE id=$1`, [job.id]);
    expect(row.rows[0].status).toBe("running");
  });

  it("retries with a delay, then fails for good after max attempts", async () => {
    await enqueue(db, "run.step", { runId: "r1" }, { maxAttempts: 2 });
    let job = (await claim(db, "w1", 60_000))!;
    expect(await fail(db, job, "w1", "boom")).toBe("queued");
    expect(await claim(db, "w1", 60_000)).toBeNull(); // backoff: not ready yet
    await db.query(`UPDATE jobs SET run_after = now() WHERE id=$1`, [job.id]);
    job = (await claim(db, "w1", 60_000))!;
    expect(await fail(db, job, "w1", "boom again")).toBe("failed");
    const h = await queueHealth(db);
    expect(h.failed_24h).toBe(1);
    expect(h.queued).toBe(0);
  });
});

describe("passwords", () => {
  it("hashes with a salt and verifies only the right password", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).not.toBe(b);
    expect(await verifyPassword("correct horse battery", a)).toBe(true);
    expect(await verifyPassword("wrong horse battery", a)).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
  });
});

describe("session cookies", () => {
  it("carry the user id and reject tampering", async () => {
    process.env.SESSION_SECRET ??= "x".repeat(40);
    const { createSessionCookie, verifySessionCookie } = await import("@/lib/auth");
    const { value } = await createSessionCookie("usr_abc123", 3);
    expect(await verifySessionCookie(value)).toEqual({ id: "usr_abc123", version: 3 });
    const [, version, exp, sig] = value.split(".");
    expect(await verifySessionCookie(`usr_other.${version}.${exp}.${sig}`)).toBeNull();
    await expect(createSessionCookie("bad.id", 1)).rejects.toThrow();
  });
});
