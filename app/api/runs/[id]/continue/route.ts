import type { NextRequest } from "next/server";
import { LIMITS } from "@/lib/config";
import { getDb } from "@/lib/db";
import * as repo from "@/lib/db/repo";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

/**
 * Queue more work for a run: check the pending companies, or when none are pending, one more
 * discovery round (under the run cap). One active job per run.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const db = await getDb();
  const run = await repo.getRun(db, id);
  if (!run) return json({ error: "not found" }, 404);
  const pending = await repo.pendingCount(db, id);
  if (pending === 0 && (await repo.runCompanyCount(db, id)) >= LIMITS.runCompanies) {
    return json({ error: `This run has reached its ${LIMITS.runCompanies}-company cap. Start a new run to look further.` }, 409);
  }
  const kind = pending > 0 ? "run.step" : "run.discover";
  const job = await enqueue(db, kind, { runId: id }, { runId: id, dedupeKey: `run:${id}`, createdBy: s.user.id });
  if (!job) return json({ error: "This run is already being worked on in the background." }, 409);
  await repo.setStopRequested(db, id, false);
  if (run.status !== "running") await repo.setRunStatus(db, id, "running", null);
  await audit(db, s.user.id, "run.continue", { type: "run", id }, { kind });
  return json({ jobId: job.id, kind }, 202);
}
