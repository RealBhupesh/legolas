import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { deleteView } from "@/lib/db/deals";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const db = await getDb();
  if (!(await deleteView(db, id, s.user))) return json({ error: "Only its creator or an admin can delete this view." }, 404);
  await audit(db, s.user.id, "view.delete", { type: "view", id });
  return json({ ok: true });
}
