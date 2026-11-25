import type { NextRequest } from "next/server";
import { LIMITS } from "@/lib/config";
import { getDb } from "@/lib/db";
import * as repo from "@/lib/db/repo";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { continueRun, discoverMore } from "@/lib/pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Next 3 companies; when none are pending, one more discovery round (under the run cap). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const db = await getDb();
  const run = await repo.getRun(db, id);
  if (!run) return json({ error: "not found" }, 404);
  if (!(await repo.claimBatch(db, id))) return json({ error: "A batch is already running for this run." }, 409);
  try {
    if ((await repo.pendingCount(db, id)) > 0) return json({ outcome: await continueRun(db, id) });
    if ((await repo.runCompanyCount(db, id)) >= LIMITS.runCompanies) {
      return json({ error: `This run has reached its ${LIMITS.runCompanies}-company cap. Start a new run to look further.` }, 409);
    }
    return json({ outcome: await discoverMore(db, id) });
  } finally {
    await repo.releaseBatch(db, id);
  }
}
