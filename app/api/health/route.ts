import { getDb } from "@/lib/db";
import { queueHealth } from "@/lib/jobs/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * For uptime monitors. Public, so it reports counts only: is the database reachable, is a
 * worker alive, how many jobs are waiting. 503 when the database is down or no worker has
 * checked in for 2 minutes while jobs are waiting.
 */
export async function GET() {
  try {
    const q = await queueHealth(await getDb());
    const workerOk = q.live_workers > 0 || q.queued === 0;
    return Response.json({ ok: workerOk, db: true, ...q }, { status: workerOk ? 200 : 503 });
  } catch {
    return Response.json({ ok: false, db: false }, { status: 503 });
  }
}
