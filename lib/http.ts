import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionCookie } from "./auth";
import { getDb } from "./db";
import { getUser, type User } from "./users";

export type Session = { sessionId: string; user: User };

/**
 * Every route handler checks the session again, even though middleware already did, and also
 * loads the account so a disabled user is locked out at once. sessionId is the user id.
 */
export async function requireSession(req: NextRequest): Promise<Session | NextResponse> {
  const id = await verifySessionCookie(req.cookies.get(SESSION_COOKIE)?.value);
  if (!id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const user = await getUser(await getDb(), id);
  if (!user || user.disabled) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return { sessionId: user.id, user };
}

export async function requireAdmin(req: NextRequest): Promise<Session | NextResponse> {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (s.user.role !== "admin") return NextResponse.json({ error: "Only admins can do this." }, { status: 403 });
  return s;
}

/** Reject cross-site state changes: the Origin header must match the Host. */
export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers / CLI tools
  try {
    return new URL(origin).host === req.headers.get("host");
  } catch {
    return false;
  }
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}
