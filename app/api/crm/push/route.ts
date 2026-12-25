import type { NextRequest } from "next/server";
import { hubspotToken } from "@/lib/crm/hubspot";
import { getDb } from "@/lib/db";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

/** Queue a one-way copy of the active pipeline to HubSpot. */
export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  if (!hubspotToken()) return json({ error: "HubSpot is not set up on this server." }, 400);
  const db = await getDb();
  const job = await enqueue(db, "crm.push", {}, { dedupeKey: "crm:hubspot", createdBy: s.user.id, maxAttempts: 1 });
  if (!job) return json({ error: "Already sending to HubSpot." }, 409);
  await audit(db, s.user.id, "crm.push_queued", { type: "crm", id: "hubspot" });
  return json({ jobId: job.id }, 202);
}
