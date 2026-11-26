import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { addShortlist, removeShortlist, shortlistView } from "@/lib/db/repo";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const Body = z.object({ company_id: z.string().min(1).max(64) });

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return json({ items: await shortlistView(await getDb()) });
}

export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "company_id required" }, 400);
  const db = await getDb();
  try {
    await addShortlist(db, b.data.company_id);
  } catch {
    return json({ error: "unknown company" }, 404);
  }
  await audit(db, s.user.id, "shortlist.add", { type: "company", id: b.data.company_id });
  return json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const id = req.nextUrl.searchParams.get("company_id");
  if (!id) return json({ error: "company_id required" }, 400);
  const db = await getDb();
  await removeShortlist(db, id);
  await audit(db, s.user.id, "shortlist.remove", { type: "company", id });
  return json({ ok: true });
}
