import { NextResponse, type NextRequest } from "next/server";
import { checkPassword, createSessionCookie, SESSION_COOKIE } from "@/lib/auth";
import { sameOrigin } from "@/lib/http";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  const body = (await req.json().catch(() => ({}))) as { password?: unknown };
  const ok = typeof body.password === "string" && (await checkPassword(body.password));
  if (!ok) {
    await new Promise((r) => setTimeout(r, 750)); // slow down guessing
    return NextResponse.json({ error: "wrong password" }, { status: 401 });
  }
  const { value, maxAge } = await createSessionCookie();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  });
  return res;
}
