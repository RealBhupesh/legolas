import type { NextRequest } from "next/server";
import { LIMITS } from "@/lib/config";
import { RunInput } from "@/lib/criteria";
import { getDb } from "@/lib/db";
import { countRecentRuns, createRun, listRuns } from "@/lib/db/repo";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return json({ runs: await listRuns(await getDb()) });
}

/** Create the run and queue its discovery job. The worker does the work in the background. */
export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const input = RunInput.safeParse(await req.json().catch(() => null));
  if (!input.success) return json({ error: "invalid thesis or criteria", details: input.error.issues.slice(0, 5) }, 400);
  const db = await getDb();
  if ((await countRecentRuns(db, s.user.id)) >= LIMITS.newRunsPerWindow) {
    return json({ error: `Rate limit: at most ${LIMITS.newRunsPerWindow} new runs per 10 minutes.` }, 429);
  }
  const runId = await createRun(db, s.user.id, input.data.thesis, input.data.criteria);
  const job = await enqueue(db, "run.discover", { runId }, { runId, dedupeKey: `run:${runId}`, createdBy: s.user.id });
  await audit(db, s.user.id, "run.create", { type: "run", id: runId }, { thesis: input.data.thesis.slice(0, 300) });
  return json({ runId, jobId: job?.id ?? null }, 202);
}
