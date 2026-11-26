import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { json, requireAdmin } from "@/lib/http";
import { queueHealth, recentFailedJobs } from "@/lib/jobs/queue";
import { listAudit } from "@/lib/users";

export const runtime = "nodejs";

/** Admin view: recent audit entries, queue state and failed jobs. */
export async function GET(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  const db = await getDb();
  return json({ audit: await listAudit(db), queue: await queueHealth(db), failed_jobs: await recentFailedJobs(db) });
}
