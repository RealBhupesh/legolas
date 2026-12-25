import type { Db } from "../db";
import { companyNote } from "./summary";

/**
 * One-way copy of the active pipeline into HubSpot, with a private app token (HUBSPOT_ACCESS_TOKEN).
 * It only adds: a company or contact HubSpot already has is linked and never changed, because the
 * team may have edited it there. What was linked is kept in crm_links, so sending again adds only
 * what is new, and a send that stopped halfway picks up where it left off.
 */
const API = "https://api.hubapi.com/crm/v3/objects";
const NOTE_TO_COMPANY = 190;
const CONTACT_TO_COMPANY = 279;
const STATE_KEY = "crm:hubspot";

export interface PushResult {
  at: string;
  companies_added: number;
  companies_found: number;
  contacts_added: number;
  contacts_found: number;
  failed: number;
  error: string | null;
}
export const hubspotToken = () => process.env.HUBSPOT_ACCESS_TOKEN?.trim() || null;

export async function crmState(db: Db): Promise<{ configured: boolean; working: boolean; last: PushResult | null; error: string | null }> {
  if (!hubspotToken()) return { configured: false, working: false, last: null, error: null };
  const [state, job] = await Promise.all([
    db.query<{ value: PushResult }>(`SELECT value FROM app_state WHERE key=$1`, [STATE_KEY]),
    db.query<{ status: string; last_error: string | null }>(`SELECT status, last_error FROM jobs WHERE kind='crm.push' ORDER BY created_at DESC LIMIT 1`),
  ]);
  const j = job.rows[0];
  return { configured: true, working: j?.status === "queued" || j?.status === "running", last: state.rows[0]?.value ?? null, error: j?.status === "failed" ? j.last_error : null };
}

/** The whole send should stop: the token is wrong or HubSpot is down. */
class HubSpotError extends Error {}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function hubspot(token: string, pause = wait) {
  async function call<T>(method: string, path: string, body: unknown): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${API}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        // The request may have gone through, so repeating a create here could add a second record.
        throw new HubSpotError("HubSpot could not be reached.");
      }
      if (res.ok) return (await res.json()) as T;
      if (res.status === 429 && attempt < 4) {
        await pause(attempt * 5_000);
        continue;
      }
      const e = (await res.json().catch(() => ({}))) as { message?: string };
      if (res.status === 401) throw new HubSpotError("HubSpot refused the access token. Check HUBSPOT_ACCESS_TOKEN.");
      if (res.status === 403) throw new HubSpotError("The HubSpot token is missing a permission. It needs to read and write companies and contacts.");
      if (res.status === 429) throw new HubSpotError("HubSpot's request limit was reached. Send again later.");
      if (res.status >= 500) throw new HubSpotError(`HubSpot is not working right now (HTTP ${res.status}).`);
      throw new Error(`HubSpot said: ${String(e.message ?? `HTTP ${res.status}`).slice(0, 200)}`);
    }
  }
  return {
    /** The id of the one record these exact values match, or null. Oldest first when there are several. */
    async find(kind: "companies" | "contacts", match: Partial<Record<string, string>>): Promise<string | null> {
      await pause(220); // Search allows 5 requests a second for the whole account.
      const filters = Object.entries(match).map(([propertyName, value]) => ({ propertyName, operator: "EQ", value }));
      const r = await call<{ results: Array<{ id: string }> }>("POST", `/${kind}/search`, { filterGroups: [{ filters }], sorts: [{ propertyName: "createdate", direction: "ASCENDING" }], limit: 1 });
      return r.results[0]?.id ?? null;
    },
    async create(kind: "companies" | "contacts" | "notes", values: Record<string, string | null | undefined>, company?: { id: string; type: number }): Promise<string> {
      const properties = Object.fromEntries(Object.entries(values).filter(([, v]) => v));
      const associations = company ? [{ to: { id: company.id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: company.type }] }] : undefined;
      return (await call<{ id: string }>("POST", `/${kind}`, { properties, associations })).id;
    },
  };
}

interface Row {
  id: string;
  display_name: string;
  primary_domain: string | null;
  phone: string | null;
  address: string | null;
  hq_city: string | null;
  hq_state: string | null;
  zip: string | null;
  revenue_low: number | null;
  revenue_high: number | null;
  signals: Array<{ text: string }> | null;
  holders: string[] | null;
  contacts: Array<{ id: string; name: string; title: string | null; email: string | null; phone: string | null }>;
}

export async function pushPipeline(db: Db, pause = wait): Promise<PushResult> {
  const token = hubspotToken();
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN is not set.");
  const hs = hubspot(token, pause);
  const [rows, linked] = await Promise.all([
    db.query<Row>(
      `SELECT c.id, c.display_name, c.primary_domain, c.phone, c.address, c.hq_city, c.hq_state, c.zip, e.revenue_low, e.revenue_high, g.signals,
              (SELECT jsonb_agg(DISTINCT h) FROM market_members m, jsonb_array_elements_text(m.holders) h WHERE m.company_id = c.id AND m.active) AS holders,
              (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'title', p.title, 'email', p.email, 'phone', p.phone) ORDER BY p.created_at, p.id), '[]'::jsonb)
               FROM contacts p WHERE p.company_id = c.id) AS contacts
       FROM shortlist s JOIN companies c ON c.id = s.company_id
       LEFT JOIN size_estimates e ON e.company_id = c.id AND e.confidence <> 'low confidence' LEFT JOIN sale_signals g ON g.company_id = c.id
       WHERE s.stage <> 'passed' ORDER BY s.added_at, c.id`,
    ),
    db.query<{ kind: string; local_id: string; external_id: string }>(`SELECT kind, local_id, external_id FROM crm_links WHERE provider='hubspot'`),
  ]);
  const links = new Map(linked.rows.map((l) => [`${l.kind}|${l.local_id}`, l.external_id]));
  const link = async (kind: string, localId: string, externalId: string) => {
    links.set(`${kind}|${localId}`, externalId);
    await db.query(`INSERT INTO crm_links (provider, kind, local_id, external_id) VALUES ('hubspot',$1,$2,$3) ON CONFLICT DO NOTHING`, [kind, localId, externalId]);
  };
  const out: PushResult = { at: new Date().toISOString(), companies_added: 0, companies_found: 0, contacts_added: 0, contacts_found: 0, failed: 0, error: null };
  const save = () => db.query(`INSERT INTO app_state (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [STATE_KEY, JSON.stringify(out)]);

  for (const c of rows.rows) {
    try {
      let company = links.get(`company|${c.id}`);
      if (!company) {
        const place = { ...(c.hq_city ? { city: c.hq_city } : {}), ...(c.hq_state ? { state: c.hq_state } : {}) };
        // A name alone could be anyone's, so without a website the city has to match too.
        const match = c.primary_domain ? { domain: c.primary_domain } : c.hq_city ? { name: c.display_name, ...place } : null;
        const found = match && (await hs.find("companies", match));
        company = found ?? (await hs.create("companies", { name: c.display_name, domain: c.primary_domain, phone: c.phone, address: c.address, zip: c.zip, ...place }));
        await link("company", c.id, company);
        if (found) out.companies_found++;
        else out.companies_added++;
      }
      if (!links.has(`note|${c.id}`)) {
        const text = companyNote(c);
        const note = text ? await hs.create("notes", { hs_timestamp: new Date().toISOString(), hs_note_body: text }, { id: company, type: NOTE_TO_COMPANY }) : null;
        if (note) await link("note", c.id, note);
      }
      for (const p of c.contacts) {
        if (links.has(`contact|${p.id}`)) continue;
        const found = p.email ? await hs.find("contacts", { email: p.email }) : null;
        const [firstname, ...rest] = p.name.split(/\s+/);
        const id = found ?? (await hs.create("contacts", { firstname, lastname: rest.join(" "), email: p.email, phone: p.phone, jobtitle: p.title }, { id: company, type: CONTACT_TO_COMPANY }));
        await link("contact", p.id, id);
        if (found) out.contacts_found++;
        else out.contacts_added++;
      }
    } catch (e) {
      out.error ??= e instanceof HubSpotError ? e.message : `${c.display_name}: ${(e as Error).message}`;
      out.failed++;
      if (e instanceof HubSpotError) break;
    }
  }
  await save();
  return out;
}
