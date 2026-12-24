import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { json, sameOrigin } from "@/lib/http";
import { canEmailReset, emailReset, useReset } from "@/lib/password-reset";
import { allowLoginAttempt, audit, clearLoginAttempts, getUser, normalizeEmail, UserError } from "@/lib/users";

export const runtime = "nodejs";

const Body = z.union([z.object({ email: z.string().max(200) }), z.object({ token: z.string().min(20).max(100), password: z.string().max(200) })]);

/** With an email: send a link. With the link's token: set the new password. Public, so neither says whether an account exists. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "Something is missing. Open the link from the email again." }, 400);
  const db = await getDb();
  if ("email" in b.data) {
    if (!canEmailReset()) return json({ error: "This server can't send email. Ask an admin to set a new password for you." }, 409);
    const email = normalizeEmail(b.data.email);
    if (!allowLoginAttempt(`reset:${email}`)) return json({ error: "Too many requests for this email. Wait 15 minutes and try again." }, 429);
    void emailReset(db, email).catch((e: Error) => console.error("password reset", e.message));
    return json({ ok: true });
  }
  try {
    const id = await useReset(db, b.data.token, b.data.password);
    await audit(db, id, "user.password_reset", { type: "user", id });
    clearLoginAttempts((await getUser(db, id))!.email);
    return json({ ok: true });
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    throw e;
  }
}
