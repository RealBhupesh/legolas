import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { recordOutreach } from "@/lib/db/outreach";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { CHANNELS } from "@/lib/outreach";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const Body = z.object({ channel: z.enum(CHANNELS), to_name: z.string().trim().max(200).optional(), subject: z.string().trim().max(300), body: z.string().trim().min(1).max(10_000) });

/** Record a message someone sent from their own mailbox or by post. Nothing is sent from here. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Write a message first." }, 400);
  const { id } = await params;
  const db = await getDb();
  if (!(await db.query(`SELECT 1 FROM companies WHERE id=$1`, [id])).rows.length) return json({ error: "unknown company" }, 404);
  const sent = await recordOutreach(db, id, s.user.id, b.data);
  if (!sent) return json({ error: "They asked not to be contacted again." }, 409);
  await audit(db, s.user.id, "outreach.sent", { type: "company", id }, { channel: b.data.channel });
  return json({ id: sent }, 201);
}
