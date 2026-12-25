import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionCookie } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const userId = (await verifySessionCookie(req.cookies.get(SESSION_COOKIE)?.value))?.id;
  if (userId) await audit(await getDb(), userId, "auth.logout", { type: "user", id: userId }).catch(() => {});
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
