import type { Channel, Outcome, OutreachRow } from "../outreach";
import { newId, type Db } from "./index";

const FOLLOW_UP = "Follow up if there is no reply";
const FOLLOW_UP_DAYS = 7;

export async function outreachFor(db: Db, companyId: string): Promise<OutreachRow[]> {
  return (
    await db.query<OutreachRow>(
      `SELECT o.id, o.channel, o.to_name, o.subject, o.body, o.sent_at, COALESCE(NULLIF(u.name, ''), u.email) AS sent_by, o.outcome, o.outcome_at
       FROM outreach o JOIN users u ON u.id = o.user_id WHERE o.company_id=$1 ORDER BY o.sent_at DESC`,
      [companyId],
    )
  ).rows;
}

/**
 * Record a message someone sent, move the company to Contacted and set a reminder to follow up.
 * Null when the company has asked not to be contacted.
 */
export async function recordOutreach(db: Db, companyId: string, userId: string, m: { channel: Channel; to_name?: string; subject: string; body: string }): Promise<string | null> {
  const id = newId("o_");
  const r = await db.query(
    `INSERT INTO outreach (id, company_id, user_id, channel, to_name, subject, body)
     SELECT $1,$2,$3,$4,$5,$6,$7 WHERE NOT EXISTS (SELECT 1 FROM outreach WHERE company_id=$2 AND outcome='declined') RETURNING id`,
    [id, companyId, userId, m.channel, m.to_name || null, m.subject, m.body],
  );
  if (!r.rows.length) return null;
  await db.query(
    `INSERT INTO shortlist (company_id, stage, owner_id, next_step, due_on) VALUES ($1,'contacted',$2,$3,CURRENT_DATE + $4::int)
     ON CONFLICT (company_id) DO UPDATE SET
       stage = CASE WHEN shortlist.stage IN ('new','researching') THEN 'contacted' ELSE shortlist.stage END,
       stage_at = CASE WHEN shortlist.stage IN ('new','researching') THEN now() ELSE shortlist.stage_at END,
       owner_id = COALESCE(shortlist.owner_id, EXCLUDED.owner_id),
       due_on = CASE WHEN shortlist.next_step IS NULL OR shortlist.next_step = $3 THEN EXCLUDED.due_on ELSE shortlist.due_on END,
       next_step = COALESCE(shortlist.next_step, EXCLUDED.next_step)`,
    [companyId, userId, FOLLOW_UP, FOLLOW_UP_DAYS],
  );
  return id;
}

/** What came of a message. A refusal moves the company to Passed and stops further messages. */
export async function setOutcome(db: Db, id: string, outcome: Outcome | null): Promise<string | null> {
  const company = (
    await db.query<{ company_id: string }>(
      `UPDATE outreach SET outcome=$2, outcome_at=CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE id=$1 RETURNING company_id`,
      [id, outcome],
    )
  ).rows[0]?.company_id;
  if (!company) return null;
  if (outcome === "declined")
    await db.query(`UPDATE shortlist SET stage='passed', stage_at=now(), next_step=NULL, due_on=NULL WHERE company_id=$1 AND stage <> 'passed'`, [company]);
  if (outcome === "replied")
    await db.query(`UPDATE shortlist SET next_step='Answer their reply', due_on=CURRENT_DATE WHERE company_id=$1 AND next_step=$2`, [company, FOLLOW_UP]);
  return company;
}
