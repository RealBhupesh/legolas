import { NextResponse, type NextRequest } from "next/server";
import { checkPassword } from "@/lib/auth";
import { DEMO_USER, demoMode } from "@/lib/demo/mode";
import { getDb } from "@/lib/db";
import { sameOrigin, setSession } from "@/lib/http";
import { canEmailReset } from "@/lib/password-reset";
import { allowLoginAttempt, audit, clearLoginAttempts, authenticate, countUsers, createUser, getUser, normalizeEmail, UserError, validEmail, type User } from "@/lib/users";

export const runtime = "nodejs";

/**
 * Email + password sign-in, 10 tries per email per 15 minutes. While no accounts exist, the first sign-in with APP_PASSWORD
 * creates the first admin account under the email given, with APP_PASSWORD as its password.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  const body = (await req.json().catch(() => ({}))) as { email?: unknown; password?: unknown; demo?: unknown };
  if (body.demo === true && demoMode()) {
    const visitor = await getUser(await getDb(), DEMO_USER);
    if (!visitor) return NextResponse.json({ error: "This server already has its own data, so the demo is not available on it." }, { status: 409 });
    return setSession(NextResponse.json({ ok: true }), visitor);
  }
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
  return setSession(NextResponse.json({ ok: true, bootstrapped }), user);
}

/** Tells the login page whether this is first-time setup, and whether it can offer a reset email. */
export async function GET() {
  return NextResponse.json({ setup: (await countUsers(await getDb())) === 0, can_reset: canEmailReset(), demo: demoMode() !== null });
}
