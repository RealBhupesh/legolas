import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { json, requireAdmin, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { audit } from "@/lib/users";
import { REFRESH_KEY } from "@/lib/weekly";

export const runtime = "nodejs";

/** Queue a fresh import of Texas A/C contractor licenses and registry records. Free public data. */
export async function POST(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const db = await getDb();
  const job = await enqueue(db, "market.import_tx_hvac", {}, { dedupeKey: REFRESH_KEY, createdBy: s.user.id, maxAttempts: 2 });
  if (!job) return json({ error: "An import is already queued or running." }, 409);
  await audit(db, s.user.id, "market.import_queued", { type: "market", id: "tx-hvac" });
  return json({ jobId: job.id }, 202);
}
