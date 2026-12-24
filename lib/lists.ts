import { insertMany, newId, type Db } from "./db";
import * as repo from "./db/repo";
import { identityDomain } from "./domains";
import { normalizeStateCode } from "./geo";
import type { ListRow } from "./list-csv";
import { distinctiveName } from "./market/import";
import { normalizeName } from "./text";

/**
 * Company lists people bring in. Each row is matched to a company already on record where that is
 * safe, and becomes a new company otherwise. A website from a list is only a lead: it counts as the
 * company's own once a run has read it and found the company's name on it.
 */
interface Known {
  id: string;
  name_norm: string;
  primary_domain: string | null;
  hq_city: string | null;
  hq_state: string | null;
}

/** The one company a row certainly means, with the reason, or null. */
export function matchRow(row: { name: string; domain: string | null; city: string | null; state: string | null }, known: Known[]): { id: string; basis: string } | null {
  const same = known.filter((k) => k.name_norm === row.name);
  if (row.domain) {
    const site = known.filter((k) => k.primary_domain === row.domain);
    const hit = site.length === 1 ? site[0] : site.find((k) => k.name_norm === row.name);
    if (hit) return { id: hit.id, basis: "same website" };
  }
  // A company on record under another website is another company.
  const open = same.filter((k) => (!row.state || !k.hq_state || k.hq_state === row.state) && (!row.domain || !k.primary_domain));
  const city = row.city?.toLowerCase();
  if (city && row.state) {
    const here = open.filter((k) => k.hq_city?.toLowerCase() === city && k.hq_state === row.state);
    if (here.length) return here.length === 1 ? { id: here[0].id, basis: "same name and city" } : null;
  }
  const unsure = open.filter((k) => !city || !k.hq_city);
  if (open.length === 1 && unsure.length === 1 && distinctiveName(row.name)) return { id: open[0].id, basis: "same distinctive name" };
  return null;
}

export async function createList(db: Db, userId: string, name: string, input: ListRow[]): Promise<{ id: string; companies: number; matched: number }> {
  const rows = input
    .map((r) => ({ ...r, norm: normalizeName(r.name), domain: identityDomain(r.website), place: { city: r.city || null, state: r.state ? normalizeStateCode(r.state) : null } }))
    .filter((r) => r.norm);
  const known = (
    await db.query<Known>(`SELECT id, name_norm, primary_domain, hq_city, hq_state FROM companies WHERE name_norm = ANY($1::text[]) OR primary_domain = ANY($2::text[]) ORDER BY first_seen_at, id`, [
      [...new Set(rows.map((r) => r.norm))],
      [...new Set(rows.map((r) => r.domain).filter(Boolean))],
    ])
  ).rows;
  const byName = new Map<string, Known[]>();
  const byDomain = new Map<string, Known[]>();
  const index = (k: Known) => {
    byName.set(k.name_norm, [...(byName.get(k.name_norm) ?? []), k]);
    if (k.primary_domain) byDomain.set(k.primary_domain, [...(byDomain.get(k.primary_domain) ?? []), k]);
  };
  known.forEach(index);

  const listId = newId("l_");
  const fresh: Array<Record<string, unknown>> = [];
  const members = new Map<string, Record<string, unknown>>();
  const freshByKey = new Map<string, string>();
  for (const r of rows) {
    const near = [...new Set([...(byName.get(r.norm) ?? []), ...(r.domain ? (byDomain.get(r.domain) ?? []) : [])])];
    const hit = matchRow({ name: r.norm, domain: r.domain, ...r.place }, near);
    const key = [r.norm, r.domain, r.place.city?.toLowerCase(), r.place.state].join("|");
    let id = hit?.id ?? freshByKey.get(key);
    if (!id) {
      id = newId("c_");
      freshByKey.set(key, id);
      fresh.push({ id, display_name: r.name, name_norm: r.norm, hq_city: r.place.city, hq_state: r.place.state, phone: r.phone || null });
    }
    if (!members.has(id)) members.set(id, { list_id: listId, company_id: id, position: members.size, website: r.domain ? (/^https?:\/\//i.test(r.website!) ? r.website : `https://${r.website}`) : null, basis: hit?.basis ?? null });
  }
  await insertMany(db, "companies", { id: "text", display_name: "text", name_norm: "text", hq_city: "text", hq_state: "text", phone: "text" }, fresh, "");
  await db.query(`INSERT INTO lists (id, user_id, name) VALUES ($1,$2,$3)`, [listId, userId, name]);
  await insertMany(db, "list_members", { list_id: "text", company_id: "text", position: "int", website: "text", basis: "text" }, [...members.values()], "");
  return { id: listId, companies: members.size, matched: [...members.values()].filter((m) => m.basis).length };
}

export async function listLists(db: Db) {
  return (
    await db.query(
      `SELECT l.id, l.name, l.user_id, l.created_at, u.name AS user_name, u.email AS user_email, (SELECT COUNT(*)::int FROM list_members m WHERE m.list_id = l.id) AS companies
       FROM lists l JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC, l.id`,
    )
  ).rows;
}

export async function listView(db: Db, id: string) {
  const list = (await db.query<{ id: string; name: string; user_id: string; created_at: string }>(`SELECT id, name, user_id, created_at FROM lists WHERE id=$1`, [id])).rows[0];
  if (!list) return null;
  const companies = await db.query(
    `SELECT c.id, c.display_name, c.county, c.hq_city, c.hq_state, c.primary_domain, c.website_url, m.website, m.basis, e.revenue_low, e.revenue_high,
            g.tier AS signal_tier, g.caution AS signal_caution, EXISTS (SELECT 1 FROM shortlist s WHERE s.company_id = c.id) AS saved, latest.run_id, latest.result_group, latest.score
     FROM list_members m JOIN companies c ON c.id = m.company_id
     LEFT JOIN size_estimates e ON e.company_id = c.id AND e.confidence <> 'low confidence'
     LEFT JOIN sale_signals g ON g.company_id = c.id
     LEFT JOIN LATERAL (SELECT rc.run_id, rc.result_group, rc.score FROM run_companies rc JOIN runs r ON r.id = rc.run_id
                        WHERE rc.company_id = c.id AND rc.status = 'done' ORDER BY r.created_at DESC LIMIT 1) latest ON true
     WHERE m.list_id = $1 ORDER BY m.position`,
    [id],
  );
  return { list, companies: companies.rows };
}

/** People delete their own lists; admins can delete any. The companies stay on record. */
export async function deleteList(db: Db, id: string, user: { id: string; role: string }): Promise<boolean> {
  const ok = (await db.query(`SELECT 1 FROM lists WHERE id=$1 AND (user_id=$2 OR $3)`, [id, user.id, user.role === "admin"])).rows.length > 0;
  if (ok) {
    await db.query(`DELETE FROM list_members WHERE list_id=$1`, [id]);
    await db.query(`DELETE FROM lists WHERE id=$1`, [id]);
  }
  return ok;
}

export interface ListSeed {
  id: string;
  name: string;
}
/**
 * Add companies from the list to a run until the run holds `cap` companies. Ones no run has checked
 * yet come first, so each new run moves further down a long list.
 */
export async function seedFromList(db: Db, runId: string, seed: ListSeed, cap: number, lines: string[]): Promise<{ added: number }> {
  let count = await repo.runCompanyCount(db, runId);
  const next = await db.query<{ id: string; display_name: string; primary_domain: string | null; website_url: string | null; website: string | null; hq_city: string | null; hq_state: string | null }>(
    `SELECT c.id, c.display_name, c.primary_domain, c.website_url, m.website, c.hq_city, c.hq_state FROM list_members m JOIN companies c ON c.id = m.company_id
     WHERE m.list_id=$1 AND NOT EXISTS (SELECT 1 FROM run_companies rc WHERE rc.run_id=$2 AND rc.company_id=c.id) 
     ORDER BY EXISTS (SELECT 1 FROM run_companies d WHERE d.company_id=c.id AND d.status='done'), m.position LIMIT $3`,
    [seed.id, runId, Math.max(0, cap - count)],
  );
  for (const c of next.rows) {
    // As with a website found by a search: it is taken as the company's own until the run has read
    // it, and dropped if the site does not name the company.
    const domain = c.primary_domain ? null : identityDomain(c.website);
    if (domain)
      await db.query(
        `UPDATE companies SET primary_domain=$2, website_url=$3 WHERE id=$1 AND primary_domain IS NULL AND identity_keys->>'rejected_domain' IS DISTINCT FROM $2`,
        [c.id, domain, c.website],
      );
    await repo.addRunCompany(db, runId, c.id, count++, {
      name: c.display_name,
      website_url: c.primary_domain ? (c.website_url ?? "") : (c.website ?? ""),
      city: c.hq_city ?? "",
      state: c.hq_state ?? "",
      reason: `From the list "${seed.name}"`,
      lead_url: "",
      confirmed: !!c.primary_domain,
    });
    lines.push(`candidate: ${c.display_name} [from list]`);
  }
  lines.push(`List "${seed.name}": ${next.rows.length} added to this run`);
  return { added: next.rows.length };
}
