import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { cachedJson, json, requireSession, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";
import { channels, setWeekly, weeklySlot, weeklyState } from "@/lib/weekly";

export const runtime = "nodejs";

/** Recent weekly updates, and how they reach the person asking. */
export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const db = await getDb();
  const admin = s.user.role === "admin";
  const [updates, state, mine] = await Promise.all([
    db.query(
      `SELECT d.id, d.period_from, d.period_to, d.content, (SELECT COUNT(*)::int FROM digest_deliveries x WHERE x.digest_id = d.id) AS sent
       FROM digests d ORDER BY d.slot DESC LIMIT 12`,
    ),
    weeklyState(db),
    db.query<{ weekly_email: boolean }>(`SELECT weekly_email FROM users WHERE id=$1`, [s.user.id]),
  ]);
  const ch = channels();
  return cachedJson(req, {
    updates: updates.rows,
    enabled: state.enabled,
    next_at: new Date(weeklySlot(new Date()).getTime() + 7 * 86_400_000).toISOString(),
    weekly_email: mine.rows[0]?.weekly_email ?? false,
    slack: !!ch.slack,
    email: !!ch.email,
    problems: admin ? ch.problems : [],
    can_manage: admin,
  });
}

const Body = z.object({ weekly_email: z.boolean().optional(), enabled: z.boolean().optional() });

/** Anyone sets their own email; only admins switch the weekly update for the team. */
export async function PATCH(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success || (b.data.weekly_email === undefined && b.data.enabled === undefined)) return json({ error: "Nothing to change." }, 400);
  if (b.data.enabled !== undefined && s.user.role !== "admin") return json({ error: "Only admins can do this." }, 403);
  const db = await getDb();
  if (b.data.weekly_email !== undefined) await db.query(`UPDATE users SET weekly_email=$2 WHERE id=$1`, [s.user.id, b.data.weekly_email]);
  if (b.data.enabled !== undefined) await setWeekly(db, b.data.enabled);
  await audit(db, s.user.id, "updates.settings", null, b.data);
  return json({ ok: true });
}
