import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { addNote } from "@/lib/db/deals";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const Body = z.object({ body: z.string().trim().min(1).max(4000) });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Write a note of up to 4,000 characters." }, 400);
  const { id } = await params;
  const db = await getDb();
  if (!(await db.query(`SELECT 1 FROM companies WHERE id=$1`, [id])).rows.length) return json({ error: "unknown company" }, 404);
  const noteId = await addNote(db, id, s.user.id, b.data.body);
  await audit(db, s.user.id, "note.add", { type: "company", id });
  return json({ id: noteId }, 201);
}
