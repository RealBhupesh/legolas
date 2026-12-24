import { NextResponse, type NextRequest } from "next/server";
import { checkPassword, createSessionCookie, SESSION_COOKIE } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { sameOrigin } from "@/lib/http";
import { allowLoginAttempt, audit, clearLoginAttempts, authenticate, countUsers, createUser, normalizeEmail, UserError, validEmail, type User } from "@/lib/users";

export const runtime = "nodejs";

/**
 * Email + password sign-in, 10 tries per email per 15 minutes. While no accounts exist, the first sign-in with APP_PASSWORD
 * creates the first admin account under the email given, with APP_PASSWORD as its password.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  const body = (await req.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
  const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!allowLoginAttempt(email)) {
    return NextResponse.json({ error: "Too many sign-in attempts for this email. Wait 15 minutes and try again." }, { status: 429 });
  }
  const db = await getDb();

  let user: User | null = null;
  let bootstrapped = false;
  if ((await countUsers(db)) === 0) {
    if (validEmail(email) && (await checkPassword(password))) {
      try {
        user = await createUser(db, { email, name: "", role: "admin", password });
        bootstrapped = true;
      } catch (e) {
        if (e instanceof UserError) return NextResponse.json({ error: e.message }, { status: 400 });
        throw e;
      }
    }
  } else if (email && password) {
    user = await authenticate(db, email, password);
  }

  if (!user) {
    await audit(db, null, "auth.login_failed", null, { email: email.slice(0, 200) });
    await new Promise((r) => setTimeout(r, 750)); // slow down guessing
    return NextResponse.json({ error: "Wrong email or password." }, { status: 401 });
  }
  clearLoginAttempts(email);
  await audit(db, user.id, bootstrapped ? "user.bootstrap_admin" : "auth.login", { type: "user", id: user.id });
  const { value, maxAge } = await createSessionCookie(user.id);
  const res = NextResponse.json({ ok: true, bootstrapped });
  res.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  });
  return res;
}

/** Tells the login page whether this is first-time setup. */
export async function GET() {
  return NextResponse.json({ setup: (await countUsers(await getDb())) === 0 });
}
