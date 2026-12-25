import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { newId, type Db } from "./db";

/**
 * Accounts and the audit trail. Node runtime only (scrypt); middleware never imports this.
 * Hash format: "scrypt$<N>$<saltB64>$<hashB64>".
 */
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number, opts: { N: number }) => Promise<Buffer>;
const N = 16384;
const KEYLEN = 32;

export type Role = "admin" | "member";
export const ROLES: Role[] = ["admin", "member"];

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled: boolean;
  created_at: string;
  last_login_at: string | null;
  session_version: number;
}

export const MIN_PASSWORD_LENGTH = 12;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, KEYLEN, { N });
  return `scrypt$${N}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, saltB64, hashB64] = stored.split("$");
  if (alg !== "scrypt" || !n || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const got = await scrypt(pw, Buffer.from(saltB64, "base64"), expected.length, { N: Number(n) });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export function normalizeEmail(e: string): string {
  return e.trim().toLowerCase();
}

export function validEmail(e: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
}

const USER_COLS = "id, email, name, role, disabled, created_at, last_login_at, session_version";

export async function countUsers(db: Db): Promise<number> {
  const r = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM users`);
  return Number(r.rows[0]?.n ?? 0);
}

export async function getUser(db: Db, id: string): Promise<User | null> {
  const r = await db.query<User>(`SELECT ${USER_COLS} FROM users WHERE id=$1`, [id]);
  return r.rows[0] ?? null;
}

export async function listUsers(db: Db): Promise<User[]> {
  return (await db.query<User>(`SELECT ${USER_COLS} FROM users ORDER BY created_at`)).rows;
}

export async function createUser(db: Db, u: { email: string; name: string; role: Role; password: string }): Promise<User> {
  const email = normalizeEmail(u.email);
  if (!validEmail(email)) throw new UserError("Enter a valid email address.");
  if (u.password.length < MIN_PASSWORD_LENGTH) throw new UserError(`Passwords need at least ${MIN_PASSWORD_LENGTH} characters.`);
  if (!ROLES.includes(u.role)) throw new UserError("Unknown role.");
  const exists = await db.query(`SELECT 1 FROM users WHERE email=$1`, [email]);
  if (exists.rows.length) throw new UserError("A user with that email already exists.");
  const id = newId("usr_");
  await db.query(`INSERT INTO users (id, email, name, role, password_hash) VALUES ($1,$2,$3,$4,$5)`, [
    id,
    email,
    u.name.trim().slice(0, 100),
    u.role,
    await hashPassword(u.password),
  ]);
  return (await getUser(db, id))!;
}

export async function updateUser(db: Db, id: string, patch: { role?: Role; disabled?: boolean; password?: string }) {
  if (patch.role !== undefined) {
    if (!ROLES.includes(patch.role)) throw new UserError("Unknown role.");
    await db.query(`UPDATE users SET role=$2 WHERE id=$1`, [id, patch.role]);
  }
  if (patch.disabled !== undefined) await db.query(`UPDATE users SET disabled=$2 WHERE id=$1`, [id, patch.disabled]);
  // A new password ends every open session, and any reset link that was sent before it.
  if (patch.password !== undefined) {
    if (patch.password.length < MIN_PASSWORD_LENGTH) throw new UserError(`Passwords need at least ${MIN_PASSWORD_LENGTH} characters.`);
    await db.query(`UPDATE users SET password_hash=$2, session_version=session_version+1 WHERE id=$1`, [id, await hashPassword(patch.password)]);
    await db.query(`DELETE FROM password_resets WHERE user_id=$1`, [id]);
  }
}

/** Never leave the system without an enabled admin. */
export async function wouldRemoveLastAdmin(db: Db, id: string, patch: { role?: Role; disabled?: boolean }): Promise<boolean> {
  if (patch.role !== "member" && patch.disabled !== true) return false;
  const r = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM users WHERE role='admin' AND NOT disabled AND id<>$1`, [id]);
  const target = await getUser(db, id);
  return target?.role === "admin" && !target.disabled && Number(r.rows[0]?.n ?? 0) === 0;
}

/** Email + password check. Same work whether or not the email exists, so timing does not reveal accounts. */
export async function authenticate(db: Db, email: string, password: string): Promise<User | null> {
  const r = await db.query<User & { password_hash: string }>(`SELECT ${USER_COLS}, password_hash FROM users WHERE email=$1`, [normalizeEmail(email)]);
  const row = r.rows[0];
  const ok = await verifyPassword(password, row?.password_hash ?? (await dummyHash()));
  if (!row || !ok || row.disabled) return null;
  await db.query(`UPDATE users SET last_login_at=now() WHERE id=$1`, [row.id]);
  const { password_hash: _omit, ...user } = row;
  return user;
}

const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_TRIES = 10;
const loginTries = new Map<string, { count: number; until: number }>();

/**
 * Counts a sign-in attempt and says whether it may proceed: 10 per email per 15 minutes. Counted
 * before the password is checked, so a burst of parallel guesses is held back too. Per web process.
 */
export function allowLoginAttempt(email: string, now = Date.now()): boolean {
  if (loginTries.size > 10_000) for (const [k, t] of loginTries) if (t.until <= now) loginTries.delete(k);
  const t = loginTries.get(email);
  if (!t || t.until <= now) loginTries.set(email, { count: 1, until: now + LOGIN_WINDOW_MS });
  else if (++t.count > LOGIN_MAX_TRIES) return false;
  return true;
}

export function clearLoginAttempts(email: string): void {
  loginTries.delete(email);
}

let dummy: Promise<string> | null = null;
function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(24).toString("base64"));
  return dummy;
}

export class UserError extends Error {}

// ------------------------------------------------------------------ audit

export async function audit(
  db: Db,
  userId: string | null,
  action: string,
  target?: { type: string; id: string } | null,
  detail: Record<string, unknown> = {},
) {
  await db.query(`INSERT INTO audit_log (id, user_id, action, target_type, target_id, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [
    newId("a_"),
    userId,
    action,
    target?.type ?? null,
    target?.id ?? null,
    JSON.stringify(detail),
  ]);
}

export async function listAudit(db: Db, limit = 200) {
  const r = await db.query(
    `SELECT a.id, a.action, a.target_type, a.target_id, a.detail, a.created_at, u.email
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     ORDER BY a.created_at DESC LIMIT $1`,
    [limit],
  );
  return r.rows;
}
