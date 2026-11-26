import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { json, requireAdmin, sameOrigin } from "@/lib/http";
import { audit, createUser, listUsers, UserError } from "@/lib/users";

export const runtime = "nodejs";

const Body = z.object({
  email: z.string().max(200),
  name: z.string().max(100).default(""),
  role: z.enum(["admin", "member"]).default("member"),
  password: z.string().max(200),
});

export async function GET(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  return json({ users: await listUsers(await getDb()) });
}

export async function POST(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Email, role and password are required." }, 400);
  const db = await getDb();
  try {
    const user = await createUser(db, b.data);
    await audit(db, s.user.id, "user.create", { type: "user", id: user.id }, { email: user.email, role: user.role });
    return json({ user }, 201);
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    throw e;
  }
}
