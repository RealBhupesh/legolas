import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { json, requireAdmin, sameOrigin } from "@/lib/http";
import { audit } from "@/lib/users";
import { buildContent, channels, emailMessage, sendEmail, sendSlack, slackText } from "@/lib/weekly";

export const runtime = "nodejs";

/** Send the last 7 days, marked as a test, to Slack and to the admin asking. Nobody else gets the email. */
export async function POST(req: NextRequest) {
  const s = await requireAdmin(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const ch = channels();
  if (!ch.slack && !ch.email) return json({ error: "Set up Slack or email first." }, 409);
  const db = await getDb();
  const now = new Date();
  const content = await buildContent(db, new Date(now.getTime() - 7 * 86_400_000), now);
  const m = emailMessage(content, ch.appUrl);
  const results = await Promise.allSettled([
    ...(ch.slack ? [sendSlack(ch.slack, `[Test] ${slackText(content, ch.appUrl)}`)] : []),
    ...(ch.email ? [sendEmail(ch.email, s.user.email, { ...m, subject: `[Test] ${m.subject}` })] : []),
  ]);
  const errors = results.flatMap((r) => (r.status === "rejected" ? [(r.reason as Error).message] : []));
  await audit(db, s.user.id, "updates.test", null, { sent: results.length - errors.length, failed: errors.length });
  if (errors.length) return json({ error: errors.join(" ") }, 502);
  return json({ ok: true });
}
