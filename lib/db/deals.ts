import type { Stage } from "../pipeline-stages";
import type { CompanyFact, FinancialFact } from "../types";
import { newId, type Db } from "./index";
import { outreachFor } from "./outreach";

/** What the team does with companies after finding them: pipeline, notes, saved views, search. */

export async function shortlistView(db: Db) {
  const r = await db.query(
    `SELECT s.company_id, s.added_at, s.stage, s.stage_at, s.next_step, s.due_on::text AS due_on, s.owner_id, u.name AS owner_name, u.email AS owner_email,
            c.display_name, c.primary_domain, c.website_url, c.hq_city, c.hq_state, c.county,
            e.revenue_low, e.revenue_high, g.tier AS signal_tier, g.caution AS signal_caution, (SELECT COUNT(*)::int FROM company_notes n WHERE n.company_id = s.company_id) AS notes,
            latest.run_id, latest.result_group, latest.score, latest.group_reason, latest.flags, latest.thesis_text
     FROM shortlist s JOIN companies c ON c.id = s.company_id
     LEFT JOIN users u ON u.id = s.owner_id
     LEFT JOIN size_estimates e ON e.company_id = s.company_id AND e.confidence <> 'low confidence'
     LEFT JOIN sale_signals g ON g.company_id = s.company_id
     LEFT JOIN LATERAL (
       SELECT rc.run_id, rc.result_group, rc.score, rc.group_reason, rc.flags, r.thesis_text
       FROM run_companies rc JOIN runs r ON r.id = rc.run_id
       WHERE rc.company_id = s.company_id AND rc.status = 'done'
       ORDER BY r.created_at DESC LIMIT 1
     ) latest ON true
     ORDER BY s.added_at DESC`,
  );
  return r.rows;
}

export async function addShortlist(db: Db, companyId: string) {
  await db.query(`INSERT INTO shortlist (company_id) VALUES ($1) ON CONFLICT DO NOTHING`, [companyId]);
}

export async function removeShortlist(db: Db, companyId: string) {
  await db.query(`DELETE FROM shortlist WHERE company_id=$1`, [companyId]);
}

/** Change a shortlisted company's stage, owner or next step (null clears the owner, step or date). False when it is not shortlisted. */
export async function updateShortlist(db: Db, companyId: string, p: { stage?: Stage; owner_id?: string | null; next_step?: string | null; due_on?: string | null }): Promise<boolean> {
  const r = await db.query(
    `UPDATE shortlist SET stage = COALESCE($2, stage),
            stage_at = CASE WHEN $2::text IS NOT NULL AND $2 <> stage THEN now() ELSE stage_at END,
            owner_id = CASE WHEN $3::boolean THEN $4 ELSE owner_id END,
            next_step = CASE WHEN $5::boolean THEN $6 ELSE next_step END,
            due_on = CASE WHEN $7::boolean THEN $8::date ELSE due_on END
     WHERE company_id=$1 RETURNING company_id`,
    [companyId, p.stage ?? null, p.owner_id !== undefined, p.owner_id ?? null, p.next_step !== undefined, p.next_step || null, p.due_on !== undefined, p.due_on || null],
  );
  return r.rows.length > 0;
}

/** People a company can be assigned to. */
export async function listTeam(db: Db) {
  return (await db.query<{ id: string; name: string; email: string }>(`SELECT id, name, email FROM users WHERE NOT disabled ORDER BY name, email`)).rows;
}

/** One company's permanent record: public data, latest checked evidence, runs, page snapshots, events and notes. */
export async function companyView(db: Db, id: string) {
  const one = async (sql: string) => (await db.query(sql, [id])).rows;
  const [company, size, signals, shortlist, runs, snapshots, events, notes, contacts, lists, outreach] = await Promise.all([
    one(`SELECT id, display_name, primary_domain, website_url, website_checked_at, website_match->>'basis' AS website_basis, hq_city, hq_state,
                county, address, zip, formed_on::text AS formed_on, entity_type, naics, phone, sole_proprietor, first_seen_at, last_seen_at,
                (SELECT COALESCE(jsonb_agg(jsonb_build_object('market', m.market, 'active', m.active, 'licenses', m.licenses, 'classes', m.classes,
                   'holders', m.holders, 'since', m.licensed_since, 'expires', m.expires_on) ORDER BY m.market), '[]'::jsonb)
                 FROM market_members m WHERE m.company_id = companies.id) AS markets
         FROM companies WHERE id=$1`),
    one(`SELECT method, confidence, revenue_low, revenue_high, employees, basis_year, detail FROM size_estimates WHERE company_id=$1`),
    one(`SELECT score, tier, signals, caution FROM sale_signals WHERE company_id=$1`),
    one(`SELECT stage, owner_id, added_at, next_step, due_on::text AS due_on FROM shortlist WHERE company_id=$1`),
    one(`SELECT rc.run_id, r.thesis_text, r.created_at, rc.status, rc.result_group, rc.score, rc.score_parts, rc.missing, rc.flags, rc.group_reason
         FROM run_companies rc JOIN runs r ON r.id = rc.run_id WHERE rc.company_id=$1 ORDER BY r.created_at DESC`),
    one(`SELECT id, run_id, url, content_type, text_status, retrieved_at, content_hash, length(text)::int AS text_chars
         FROM pages WHERE company_id=$1 ORDER BY retrieved_at DESC LIMIT 100`),
    one(`SELECT id, kind, occurred_at, detected_at, source_url, quote, data FROM company_events WHERE company_id=$1 ORDER BY detected_at DESC LIMIT 100`),
    one(`SELECT n.id, n.body, n.created_at, n.user_id, u.name, u.email FROM company_notes n JOIN users u ON u.id = n.user_id
         WHERE n.company_id=$1 ORDER BY n.created_at DESC`),
    one(`SELECT id, name, title, email, phone FROM contacts WHERE company_id=$1 ORDER BY created_at, id`),
    one(`SELECT l.id, l.name, m.website FROM list_members m JOIN lists l ON l.id = m.list_id WHERE m.company_id=$1 ORDER BY l.created_at DESC LIMIT 5`),
    outreachFor(db, id),
  ]);
  if (!company[0]) return null;
  // Facts from the newest run that finished checking this company.
  const latest = runs.find((r) => r.status === "done")?.run_id ?? null;
  const [facts, financial] = latest
    ? await Promise.all([
        db.query<CompanyFact>(`SELECT * FROM facts WHERE run_id=$1 AND company_id=$2`, [latest, id]),
        db.query<{ data: FinancialFact }>(`SELECT data FROM financial_facts WHERE run_id=$1 AND company_id=$2`, [latest, id]),
      ])
    : [{ rows: [] }, { rows: [] }];
  return {
    company: company[0], size: size[0] ?? null, signals: signals[0] ?? null, shortlist: shortlist[0] ?? null, runs, snapshots, events, notes, contacts, lists, outreach,
    facts: facts.rows, financial: financial.rows.map((r) => r.data),
  };
}

export async function addNote(db: Db, companyId: string, userId: string, body: string): Promise<string> {
  const id = newId("n_");
  await db.query(`INSERT INTO company_notes (id, company_id, user_id, body) VALUES ($1,$2,$3,$4)`, [id, companyId, userId, body]);
  return id;
}

/** People delete their own notes; admins can delete any. */
export async function deleteNote(db: Db, id: string, user: { id: string; role: string }): Promise<boolean> {
  return (await db.query(`DELETE FROM company_notes WHERE id=$1 AND (user_id=$2 OR $3) RETURNING id`, [id, user.id, user.role === "admin"])).rows.length > 0;
}

export interface ContactInput {
  name: string;
  title?: string;
  email?: string;
  phone?: string;
}
/** A person to talk to at a company, entered by the team. */
export async function addContact(db: Db, companyId: string, userId: string, c: ContactInput): Promise<string> {
  const id = newId("ct_");
  await db.query(`INSERT INTO contacts (id, company_id, name, title, email, phone, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
    id, companyId, c.name, c.title || null, c.email || null, c.phone || null, userId,
  ]);
  return id;
}

export async function deleteContact(db: Db, id: string): Promise<string | null> {
  return (await db.query<{ company_id: string }>(`DELETE FROM contacts WHERE id=$1 RETURNING company_id`, [id])).rows[0]?.company_id ?? null;
}

export async function listViews(db: Db) {
  return (await db.query(`SELECT id, name, query, user_id FROM saved_views ORDER BY name, id`)).rows;
}

export async function saveView(db: Db, userId: string, name: string, query: string): Promise<string> {
  const id = newId("v_");
  await db.query(`INSERT INTO saved_views (id, user_id, name, query) VALUES ($1,$2,$3,$4)`, [id, userId, name, query]);
  return id;
}

export async function deleteView(db: Db, id: string, user: { id: string; role: string }): Promise<boolean> {
  return (await db.query(`DELETE FROM saved_views WHERE id=$1 AND (user_id=$2 OR $3) RETURNING id`, [id, user.id, user.role === "admin"])).rows.length > 0;
}

/** The latest changes in the public license records, newest first. */
export async function recentChanges(db: Db, market: string, limit = 200) {
  const r = await db.query(
    `SELECT e.id, e.kind, e.detected_at, e.data, c.id AS company_id, c.display_name, c.county, c.hq_city, (s.company_id IS NOT NULL) AS saved
     FROM company_events e JOIN companies c ON c.id = e.company_id LEFT JOIN shortlist s ON s.company_id = c.id
     WHERE (e.kind LIKE 'market.%' OR e.kind LIKE 'license.%') AND COALESCE(e.data->>'market', 'tx-hvac') = $2
     ORDER BY e.detected_at DESC, (s.company_id IS NOT NULL) DESC, e.kind, e.id LIMIT $1`,
    [limit, market],
  );
  return r.rows;
}

/** Command-palette search over companies and runs. Names starting with the query come first. */
export async function search(db: Db, raw: string) {
  const q = raw.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim();
  if (q.length < 2) return { companies: [], runs: [] };
  const [companies, runs] = await Promise.all([
    db.query(
      `SELECT id, display_name, primary_domain, county, hq_city, hq_state FROM companies WHERE name_norm LIKE $1 OR primary_domain LIKE $1
       ORDER BY (name_norm LIKE $2) DESC, length(name_norm), id LIMIT 8`,
      [`%${q}%`, `${q}%`],
    ),
    db.query(`SELECT id, thesis_text, created_at FROM runs WHERE thesis_text ILIKE $1 ORDER BY created_at DESC LIMIT 5`, [`%${q.replace(/ +/g, "%")}%`]),
  ]);
  return { companies: companies.rows, runs: runs.rows };
}
