import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import * as repo from "@/lib/db/repo";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { cancelRunJobs } from "@/lib/jobs/queue";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

/** Cancel queued work for a run. A batch already running finishes and then stops. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const db = await getDb();
  if (!(await repo.getRun(db, id))) return json({ error: "not found" }, 404);
  await repo.setStopRequested(db, id, true);
  const cancelled = await cancelRunJobs(db, id);
  if (cancelled > 0) await repo.setRunStatus(db, id, "partial", "Stopped by a user. Use Continue to resume.");
  await audit(db, s.user.id, "run.stop", { type: "run", id }, { cancelled });
  return json({ cancelled });
}
