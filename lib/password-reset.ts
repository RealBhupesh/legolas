import { createHash, randomBytes } from "node:crypto";
import { APP_NAME } from "./brand";
import type { Db } from "./db";
import { audit, updateUser, UserError, type User } from "./users";
import { channels, sendEmail } from "./weekly";

/** Reset links sent by email. A link works once, for an hour, and any password change cancels it. */
const TTL_MINUTES = 60;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Needs email and APP_URL: a link built from the request's own host could be pointed at another site. */
export function canEmailReset(): boolean {
  const ch = channels();
  return !!ch.email && !!ch.appUrl;
}

export async function createReset(db: Db, email: string): Promise<{ user: { id: string; email: string }; token: string } | null> {
  const user = (await db.query<{ id: string; email: string }>(`SELECT id, email FROM users WHERE email=$1 AND NOT disabled`, [email])).rows[0];
  if (!user) return null;
  const token = randomBytes(32).toString("base64url");
  await db.query(`DELETE FROM password_resets WHERE user_id=$1 OR expires_at < now()`, [user.id]);
  await db.query(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '${TTL_MINUTES} minutes')`, [hash(token), user.id]);
  return { user, token };
}

/** Finishes in the background, so the answer takes the same time whether or not the account exists. */
export async function emailReset(db: Db, email: string): Promise<void> {
  const ch = channels();
  if (!ch.email || !ch.appUrl) return;
  const r = await createReset(db, email);
  if (!r) return;
  // After "#", so the link's secret never reaches a server log.
  const link = `${ch.appUrl}/reset#${r.token}`;
  const lines = [`Someone asked to reset your ${APP_NAME} password.`, `Choose a new one within an hour: ${link}`, "If it wasn't you, ignore this email. Your password stays the same."];
  try {
    await sendEmail(ch.email, r.user.email, {
      subject: `Reset your ${APP_NAME} password`,
      text: lines.join("\n\n"),
      html: `<div style="font:14px/1.5 system-ui,sans-serif;color:#1a2421"><p>${lines[0]}</p><p><a href="${link}" style="color:#0a6b58">Choose a new password</a>. The link works for an hour.</p><p>${lines[2]}</p></div>`,
    });
  } catch (e) {
    await audit(db, null, "user.password_reset_failed", { type: "user", id: r.user.id }, { error: (e as Error).message });
  }
}

export async function useReset(db: Db, token: string, password: string): Promise<User["id"]> {
  // Claimed and deleted in one statement, so two requests can't both use a link.
  const { rows } = await db.query<{ user_id: string; expires_at: string | Date }>(
    `DELETE FROM password_resets WHERE token_hash=$1 AND expires_at > now() AND EXISTS (SELECT 1 FROM users u WHERE u.id = user_id AND NOT u.disabled) RETURNING user_id, expires_at`,
    [hash(token)],
  );
  if (!rows[0]) throw new UserError("This link has expired or was already used. Ask for a new one.");
  try {
    await updateUser(db, rows[0].user_id, { password });
  } catch (e) {
    // A password that is too short must not use up the link.
    await db.query(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [hash(token), rows[0].user_id, new Date(rows[0].expires_at).toISOString()]);
    throw e;
  }
  return rows[0].user_id;
}
