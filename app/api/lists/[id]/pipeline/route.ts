import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

/** Add every company on the list to the pipeline. Ones already there keep their stage. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const db = await getDb();
  const added = (await db.query(`INSERT INTO shortlist (company_id) SELECT company_id FROM list_members WHERE list_id=$1 ORDER BY position ON CONFLICT DO NOTHING RETURNING company_id`, [id])).rows.length;
  await audit(db, s.user.id, "shortlist.add_list", { type: "list", id }, { added });
  return json({ added });
}
