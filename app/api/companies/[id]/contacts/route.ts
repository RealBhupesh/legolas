import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { addContact } from "@/lib/db/deals";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const text = z.string().trim().max(200).optional();
const Body = z.object({ name: z.string().trim().min(1).max(200), title: text, phone: text, email: z.union([z.literal(""), z.email().max(200)]).optional() });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: b.error.issues[0]?.path[0] === "email" ? "That email address doesn't look right." : "Enter the contact's name." }, 400);
  const { id } = await params;
  const db = await getDb();
  if (!(await db.query(`SELECT 1 FROM companies WHERE id=$1`, [id])).rows.length) return json({ error: "unknown company" }, 404);
  const contactId = await addContact(db, id, s.user.id, b.data);
  await audit(db, s.user.id, "contact.add", { type: "company", id });
  return json({ id: contactId }, 201);
}
