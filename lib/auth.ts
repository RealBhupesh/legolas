/**
 * Signed, httpOnly session cookies. Web Crypto only, so the same code runs in middleware
 * (edge runtime) and in route handlers (node). Cookie: "<userId>.<version>.<expiresMs>.<hmac>".
 * Middleware only checks the signature; route handlers also load the user and reject
 * disabled accounts and sessions from before a password change (see requireSession in lib/http.ts).
 */
export const SESSION_COOKIE = "dd_session";
const TTL_MS = 12 * 60 * 60 * 1000;

const enc = new TextEncoder();

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to at least 32 characters");
  return s;
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function createSessionCookie(userId: string, version: number): Promise<{ value: string; maxAge: number }> {
  if (!/^[A-Za-z0-9_]+$/.test(userId)) throw new Error("bad user id");
  const exp = Date.now() + TTL_MS;
  const payload = `${userId}.${Math.trunc(version)}.${exp}`;
  return { value: `${payload}.${await hmac(payload)}`, maxAge: Math.floor(TTL_MS / 1000) };
}

/** The user id and session version when the cookie is valid and unexpired, else null. */
export async function verifySessionCookie(value: string | undefined | null): Promise<{ id: string; version: number } | null> {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const [id, version, exp, sig] = parts;
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return null;
  try {
    if (!safeEqual(sig, await hmac(`${id}.${version}.${exp}`))) return null;
  } catch {
    return null;
  }
  return { id, version: Number(version) };
}

/**
 * Constant-time check against APP_PASSWORD (compares HMACs of both). Used only to create the
 * first admin account while the users table is empty.
 */
export async function checkPassword(given: string): Promise<boolean> {
  const expected = process.env.APP_PASSWORD;
  if (!expected) return false;
  return safeEqual(await hmac(`pw:${given}`), await hmac(`pw:${expected}`));
}
