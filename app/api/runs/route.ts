import type { NextRequest } from "next/server";
import { LIMITS } from "@/lib/config";
import { RunInput } from "@/lib/criteria";
import { getDb } from "@/lib/db";
import { countRecentRuns, createRun, listRuns, setRunStatus } from "@/lib/db/repo";
import { cachedJson, json, requireSession, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { listView } from "@/lib/lists";
import { describeFilters, marketFiltersFromParams } from "@/lib/market/seed";
import { marketCompanies } from "@/lib/market/view";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return cachedJson(req, { runs: await listRuns(await getDb()) });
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
  let market = null;
  if (input.data.market !== undefined) {
    const filters = { ...marketFiltersFromParams(new URLSearchParams(input.data.market)), page: 1 };
    if ((await marketCompanies(db, filters)).total === 0) return json({ error: "No Market companies match this filter." }, 400);
    market = { filters, summary: describeFilters(filters) };
  }
  let list = null;
  if (input.data.list !== undefined && !market) {
    const found = await listView(db, input.data.list);
    if (!found?.companies.length) return json({ error: "That list no longer exists." }, 400);
    list = { id: found.list.id, name: found.list.name };
  }
  const runId = await createRun(db, s.user.id, input.data.thesis, input.data.criteria);
  if (market) await setRunStatus(db, runId, "running", null, { market });
  if (list) await setRunStatus(db, runId, "running", null, { list });
  const job = await enqueue(db, "run.discover", { runId }, { runId, dedupeKey: `run:${runId}`, createdBy: s.user.id });
  await audit(db, s.user.id, "run.create", { type: "run", id: runId }, { thesis: input.data.thesis.slice(0, 300), market: market?.summary, list: list?.name });
  return json({ runId, jobId: job?.id ?? null }, 202);
}
