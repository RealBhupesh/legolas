import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { json, requireAdmin, sameOrigin } from "@/lib/http";
import { audit, getUser, updateUser, UserError, wouldRemoveLastAdmin } from "@/lib/users";

export const runtime = "nodejs";

const Body = z.object({
  role: z.enum(["admin", "member"]).optional(),
  disabled: z.boolean().optional(),
  password: z.string().max(200).optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const { id } = await params;
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Nothing to change." }, 400);
  const db = await getDb();
  if (!(await getUser(db, id))) return json({ error: "not found" }, 404);
  if (await wouldRemoveLastAdmin(db, id, b.data)) return json({ error: "Keep at least one active admin." }, 409);
  try {
    await updateUser(db, id, b.data);
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    throw e;
  }
  const changed = { ...b.data, password: b.data.password !== undefined ? "reset" : undefined };
  await audit(db, s.user.id, "user.update", { type: "user", id }, changed);
  return json({ user: await getUser(db, id) });
}
