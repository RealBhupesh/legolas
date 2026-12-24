import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { deleteNote } from "@/lib/db/deals";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const db = await getDb();
  if (!(await deleteNote(db, id, s.user))) return json({ error: "You can only delete your own notes." }, 404);
  await audit(db, s.user.id, "note.delete", { type: "note", id });
  return json({ ok: true });
}
