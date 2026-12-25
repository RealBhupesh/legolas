import type { NextRequest } from "next/server";
import { LIMITS } from "@/lib/config";
import { getDb } from "@/lib/db";
import { cachedJson, json, requireSession, sameOrigin } from "@/lib/http";
import { deleteList, listView } from "@/lib/lists";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const view = await listView(await getDb(), (await params).id);
  if (!view) return json({ error: "list not found" }, 404);
  return cachedJson(req, { ...view, can_delete: s.user.role === "admin" || view.list.user_id === s.user.id, run_cap: LIMITS.runCompanies });
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const db = await getDb();
  if (!(await deleteList(db, id, s.user))) return json({ error: "You can only delete your own lists." }, 404);
  await audit(db, s.user.id, "list.delete", { type: "list", id });
  return json({ ok: true });
}
