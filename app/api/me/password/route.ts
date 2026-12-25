import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { json, requireSession, sameOrigin, setSession } from "@/lib/http";
import { allowLoginAttempt, audit, authenticate, clearLoginAttempts, getUser, updateUser, UserError } from "@/lib/users";

export const runtime = "nodejs";

const Body = z.object({ current: z.string().max(200), password: z.string().max(200) });

/** Change your own password. Every other session ends; this one gets a fresh cookie. */
export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Enter your current password and a new one." }, 400);
  if (!allowLoginAttempt(s.user.email)) return json({ error: "Too many tries. Wait 15 minutes and try again." }, 429);
  const db = await getDb();
  if (!(await authenticate(db, s.user.email, b.data.current))) return json({ error: "Your current password is wrong." }, 400);
  try {
    await updateUser(db, s.user.id, { password: b.data.password });
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    throw e;
  }
  clearLoginAttempts(s.user.email);
  await audit(db, s.user.id, "user.password_change", { type: "user", id: s.user.id });
  return setSession(NextResponse.json({ ok: true }), (await getUser(db, s.user.id))!);
}
