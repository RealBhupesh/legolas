import type { NextRequest } from "next/server";
import { LIMITS } from "@/lib/config";
import { RunInput } from "@/lib/criteria";
import { getDb } from "@/lib/db";
import { countRecentRuns, listRuns } from "@/lib/db/repo";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { startRun } from "@/lib/pipeline";

export const runtime = "nodejs";
export const maxDuration = 300; // above the 240 s request deadline; confirm your host's ceiling

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return json({ runs: await listRuns(await getDb()) });
}

/** Request 1: create the run and discover candidates. */
export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const input = RunInput.safeParse(await req.json().catch(() => null));
  if (!input.success) return json({ error: "invalid thesis or criteria", details: input.error.issues.slice(0, 5) }, 400);
  const db = await getDb();
  if ((await countRecentRuns(db, s.sessionId)) >= LIMITS.newRunsPerWindow) {
    return json({ error: `Rate limit: at most ${LIMITS.newRunsPerWindow} new runs per 10 minutes.` }, 429);
  }
  const { runId, outcome } = await startRun(db, s.sessionId, input.data.thesis, input.data.criteria);
  return json({ runId, outcome });
}
