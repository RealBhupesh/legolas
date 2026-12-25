import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createSessionCookie, SESSION_COOKIE, verifySessionCookie } from "./auth";
import { getDb } from "./db";
import { demoMode } from "./demo/mode";
import { getUser, type User } from "./users";

export type Session = { sessionId: string; user: User };

/**
 * Every route handler checks the session again, even though middleware already did, and also
 * loads the account so a disabled user is locked out at once. sessionId is the user id.
 */
export async function requireSession(req: NextRequest): Promise<Session | NextResponse> {
  const session = await verifySessionCookie(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const user = await getUser(await getDb(), session.id);
  if (!user || user.disabled || user.session_version !== session.version) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (demoMode() === "readonly" && req.method !== "GET") return NextResponse.json({ error: "This is a read-only demo. Run your own copy to make changes." }, { status: 403 });
  return { sessionId: user.id, user };
}

export async function requireAdmin(req: NextRequest): Promise<Session | NextResponse> {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (s.user.role !== "admin") return NextResponse.json({ error: "Only admins can do this." }, { status: 403 });
  return s;
}

/** Sign a person in: the cookie works until it expires, their password changes or their access is turned off. */
export async function setSession(res: NextResponse, user: Pick<User, "id" | "session_version">): Promise<NextResponse> {
  const { value, maxAge } = await createSessionCookie(user.id, user.session_version);
  res.cookies.set(SESSION_COOKIE, value, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge });
  return res;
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

/** JSON with an ETag: a client that already holds this exact body gets an empty 304 instead. */
export function cachedJson(req: NextRequest, data: unknown): NextResponse {
  const body = JSON.stringify(data);
  const etag = `W/"${createHash("sha1").update(body).digest("base64url")}"`;
  const headers = { etag, "cache-control": "private, no-cache", vary: "cookie" };
  if (req.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers });
  return new NextResponse(body, { headers: { ...headers, "content-type": "application/json" } });
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}
