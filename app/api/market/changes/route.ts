import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { recentChanges } from "@/lib/db/deals";
import { cachedJson, requireSession } from "@/lib/http";
import { marketFiltersFromParams } from "@/lib/market/filters";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return cachedJson(req, { changes: await recentChanges(await getDb(), marketFiltersFromParams(req.nextUrl.searchParams).market!) });
}
