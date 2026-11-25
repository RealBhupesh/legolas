import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionCookie } from "./auth";

/** Every route handler checks the session again, even though middleware already did. */
export async function requireSession(req: NextRequest): Promise<{ sessionId: string } | NextResponse> {
  const id = await verifySessionCookie(req.cookies.get(SESSION_COOKIE)?.value);
  if (!id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return { sessionId: id };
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
