import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { json, requireAdmin, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

/**
 * Queue size work. Body {download: true} streams SBA's PPP files first (about 5 GB, 20+ minutes);
 * otherwise stored loans are re-linked and estimates recomputed in seconds. Both are free.
 */
export async function POST(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const body = (await req.json().catch(() => ({}))) as { download?: unknown };
  const download = body.download === true;
  const db = await getDb();
  const kind = download ? "market.import_ppp" : "market.estimate_sizes";
  const job = await enqueue(db, kind, {}, { dedupeKey: "market:tx-hvac:sizes", createdBy: s.user.id, maxAttempts: 2 });
  if (!job) return json({ error: "Size work is already queued or running." }, 409);
  await audit(db, s.user.id, `${kind}_queued`, { type: "market", id: "tx-hvac" });
  return json({ jobId: job.id }, 202);
}
