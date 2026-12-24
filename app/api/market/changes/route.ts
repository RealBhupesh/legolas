import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { recentChanges } from "@/lib/db/deals";
import { cachedJson, requireSession } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return cachedJson(req, { changes: await recentChanges(await getDb()) });
}
