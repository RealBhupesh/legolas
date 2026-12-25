import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { json, requireAdmin, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { MARKET_IDS, type MarketId } from "@/lib/market/markets";
import { audit } from "@/lib/users";
import { REFRESH_KEY } from "@/lib/weekly";

export const runtime = "nodejs";

const Body = z.object({ market: z.enum(MARKET_IDS as [MarketId, ...MarketId[]]) });

/** Queue a fresh import of one market's license records. Free public data. */
export async function POST(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Choose one of the listed markets." }, 400);
  const db = await getDb();
  const job = await enqueue(db, "market.import", b.data, { dedupeKey: REFRESH_KEY, createdBy: s.user.id, maxAttempts: 2 });
  if (!job) return json({ error: "Another import is already queued or running. Wait for it to finish." }, 409);
  await audit(db, s.user.id, "market.import_queued", { type: "market", id: b.data.market });
  return json({ jobId: job.id }, 202);
}
