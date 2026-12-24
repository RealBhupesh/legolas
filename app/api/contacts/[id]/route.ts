import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { deleteContact } from "@/lib/db/deals";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const db = await getDb();
  const company = await deleteContact(db, (await params).id);
  if (!company) return json({ error: "That contact is already gone." }, 404);
  await audit(db, s.user.id, "contact.delete", { type: "company", id: company });
  return json({ ok: true });
}
