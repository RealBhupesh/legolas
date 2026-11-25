import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { pageText } from "@/lib/db/repo";
import { json, requireSession } from "@/lib/http";

export const runtime = "nodejs";

/** Stored page text, returned as JSON and rendered by the UI as plain text only. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id } = await params;
  const p = await pageText(await getDb(), id);
  if (!p) return json({ error: "not found" }, 404);
  return json(p);
}
