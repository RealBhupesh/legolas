import type { NextRequest } from "next/server";
import { z } from "zod";
import { SEARCH_PRICE_USD } from "@/lib/config";
import { getDb } from "@/lib/db";
import { json, requireAdmin, sameOrigin } from "@/lib/http";
import { enqueue } from "@/lib/jobs/queue";
import { DEFAULT_MARKET, MARKET_IDS, type MarketId } from "@/lib/market/markets";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const Body = z.object({ limit: z.number().int().min(1).max(200), market: z.enum(MARKET_IDS as [MarketId, ...MarketId[]]).default(DEFAULT_MARKET) });

/** Queue a website search for the next N companies. One paid search each, under the daily caps. */
export async function POST(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Choose between 1 and 200 companies." }, 400);
  const db = await getDb();
  const job = await enqueue(db, "market.find_websites", b.data, { dedupeKey: "market:websites", createdBy: s.user.id, maxAttempts: 2 });
  if (!job) return json({ error: "A website search is already queued or running." }, 409);
  const maxUsd = b.data.limit * SEARCH_PRICE_USD;
  await audit(db, s.user.id, "market.find_websites_queued", { type: "market", id: b.data.market }, { limit: b.data.limit, max_search_usd: maxUsd });
  return json({ jobId: job.id, max_search_usd: maxUsd }, 202);
}
