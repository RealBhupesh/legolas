import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { search } from "@/lib/db/deals";
import { json, requireSession } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return json(await search(await getDb(), (req.nextUrl.searchParams.get("q") ?? "").slice(0, 100)));
}
