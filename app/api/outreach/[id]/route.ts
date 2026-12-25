import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { setOutcome } from "@/lib/db/outreach";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { OUTCOMES } from "@/lib/outreach";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const Body = z.object({ outcome: z.enum(OUTCOMES).nullable() });

/** Say what came of a message: they replied, or they are not interested. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Nothing to change." }, 400);
  const db = await getDb();
  const company = await setOutcome(db, (await params).id, b.data.outcome);
  if (!company) return json({ error: "That message is already gone." }, 404);
  await audit(db, s.user.id, "outreach.outcome", { type: "company", id: company }, b.data);
  return json({ ok: true });
}
