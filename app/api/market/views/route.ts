import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { saveView } from "@/lib/db/deals";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const Body = z.object({ name: z.string().trim().min(1).max(60), query: z.string().max(1000) });

/** Save the current Market filter under a name, for the whole team. */
export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Give the view a name of up to 60 characters." }, 400);
  const db = await getDb();
  const id = await saveView(db, s.user.id, b.data.name, b.data.query);
  await audit(db, s.user.id, "view.save", { type: "view", id }, { name: b.data.name });
  return json({ id }, 201);
}
