import { createHash } from "node:crypto";
import type { UsageRow, UsageStore } from "../ai/client";
import { LIMITS, RUNTIME } from "../config";
import type { SpendSoFar } from "../limits";
import type {
  CompanyFact,
  Criteria,
  FinancialFact,
  MarginBenchmark,
  Page,
  ScoreResult,
} from "../types";
import { insertMany, newId, type Db } from "./index";

export type RunStatus = "running" | "partial" | "complete" | "limited" | "failed";

export interface RunRow {
  id: string;
  session_id: string;
  thesis_text: string;
  criteria: Criteria;
  status: RunStatus;
  stop_reason: string | null;
  cursor: { searched?: string[]; discover_rounds?: number; market?: import("../market/seed").MarketSeed };
  stop_requested?: boolean;
  log: Array<{ at: string; line: string }>;
  created_at: string;
}

export interface Candidate {
  name: string;
  website_url: string;
  city: string;
  state: string;
  reason: string;
  lead_url: string;
  confirmed: boolean;
}

export function usageStore(db: Db): UsageStore {
  return {
    async spent(runId): Promise<SpendSoFar> {
      const sums = (where: string, params: unknown[] = []) =>
        db.query<{ cost: number; searches: number }>(
          `SELECT COALESCE(SUM(cost_usd),0)::float AS cost, COALESCE(SUM(web_search_requests),0)::int AS searches FROM api_usage WHERE ${where}`,
          params,
        );
      const [day, run] = await Promise.all([
        sums("created_at >= date_trunc('day', now())"),
        runId ? sums("run_id = $1", [runId]) : null,
      ]);
      return {
        runSpendUsd: Number(run?.rows[0]?.cost ?? 0),
        runSearches: Number(run?.rows[0]?.searches ?? 0),
        daySpendUsd: Number(day.rows[0]?.cost ?? 0),
        daySearches: Number(day.rows[0]?.searches ?? 0),
      };
    },
    async record(row: UsageRow) {
      await db.query(
        `INSERT INTO api_usage (id, run_id, stage, model, input_tokens, output_tokens, cache_tokens,
           web_search_requests, web_fetch_requests, cost_usd, search_cost_usd, outcome)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          newId("u_"),
          row.run_id,
          row.stage,
          row.model,
          row.input_tokens,
          row.output_tokens,
          row.cache_tokens,
          row.web_search_requests,
          row.web_fetch_requests,
          row.cost_usd,
          row.search_cost_usd,
          row.outcome,
        ],
      );
    },
  };
}

// ------------------------------------------------------------------ runs

export async function countRecentRuns(db: Db, sessionId: string): Promise<number> {
  const r = await db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM runs WHERE session_id = $1 AND created_at > now() - ($2::int * interval '1 millisecond')`,
    [sessionId, LIMITS.newRunsWindowMs],
  );
  return Number(r.rows[0]?.n ?? 0);
}

export async function createRun(db: Db, sessionId: string, thesis: string, criteria: Criteria): Promise<string> {
  const id = newId("r_");
  await db.query(`INSERT INTO runs (id, session_id, thesis_text, criteria, status) VALUES ($1,$2,$3,$4,'running')`, [
    id,
    sessionId,
    thesis,
    JSON.stringify(criteria),
  ]);
  return id;
}

export async function getRun(db: Db, id: string): Promise<RunRow | null> {
  const r = await db.query<RunRow>(`SELECT * FROM runs WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

export async function setRunStatus(db: Db, id: string, status: RunStatus, stopReason: string | null, cursor?: RunRow["cursor"]) {
  if (cursor) {
    await db.query(`UPDATE runs SET status=$2, stop_reason=$3, cursor=$4, updated_at=now() WHERE id=$1`, [id, status, stopReason, JSON.stringify(cursor)]);
  } else {
    await db.query(`UPDATE runs SET status=$2, stop_reason=$3, updated_at=now() WHERE id=$1`, [id, status, stopReason]);
  }
}

export async function setStopRequested(db: Db, id: string, value: boolean) {
  await db.query(`UPDATE runs SET stop_requested=$2, updated_at=now() WHERE id=$1`, [id, value]);
}

export async function appendLog(db: Db, id: string, lines: string[]) {
  if (!lines.length) return;
  const entries = lines.map((line) => ({ at: new Date().toISOString(), line }));
  await db.query(`UPDATE runs SET log = log || $2::jsonb, updated_at=now() WHERE id=$1`, [id, JSON.stringify(entries)]);
}

/**
 * One active batch per run. A conditional UPDATE acts as the row lock: only one request can
 * move batch_lease_until into the future. A lease (not a held transaction) survives the
 * 240-second batch without pinning a connection, and expires if a request dies.
 */
export async function claimBatch(db: Db, runId: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE runs SET batch_lease_until = now() + ($2::int * interval '1 millisecond')
     WHERE id = $1 AND (batch_lease_until IS NULL OR batch_lease_until < now()) RETURNING id`,
    [runId, RUNTIME.batchLeaseMs],
  );
  return r.rows.length === 1;
}

export async function releaseBatch(db: Db, runId: string) {
  await db.query(`UPDATE runs SET batch_lease_until = NULL WHERE id = $1`, [runId]);
}

// ------------------------------------------------------------------ companies

export async function upsertCompany(
  db: Db,
  c: { display_name: string; name_norm: string; primary_domain: string | null; website_url: string; hq_city: string; hq_state: string | null },
): Promise<string> {
  if (c.primary_domain) {
    const existing = await db.query<{ id: string }>(`SELECT id FROM companies WHERE primary_domain=$1 AND name_norm=$2 LIMIT 1`, [
      c.primary_domain,
      c.name_norm,
    ]);
    if (existing.rows[0]) {
      await db.query(`UPDATE companies SET last_seen_at=now() WHERE id=$1`, [existing.rows[0].id]);
      return existing.rows[0].id;
    }
  }
  const id = newId("c_");
  await db.query(
    `INSERT INTO companies (id, display_name, name_norm, primary_domain, website_url, hq_city, hq_state, identity_keys)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, c.display_name, c.name_norm, c.primary_domain, c.website_url || null, c.hq_city || null, c.hq_state, JSON.stringify({ domain: c.primary_domain, name: c.name_norm })],
  );
  return id;
}

export async function addRunCompany(db: Db, runId: string, companyId: string, position: number, candidate: Candidate) {
  await db.query(
    `INSERT INTO run_companies (run_id, company_id, position, status, candidate) VALUES ($1,$2,$3,'pending',$4)
     ON CONFLICT (run_id, company_id) DO NOTHING`,
    [runId, companyId, position, JSON.stringify(candidate)],
  );
}

export async function runCompanyCount(db: Db, runId: string): Promise<number> {
  const r = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM run_companies WHERE run_id=$1`, [runId]);
  return Number(r.rows[0]?.n ?? 0);
}

export interface PendingCompany {
  company_id: string;
  display_name: string;
  primary_domain: string | null;
  aliases: string[];
  candidate: Candidate;
}

export async function nextPending(db: Db, runId: string, limit: number): Promise<PendingCompany[]> {
  const r = await db.query<PendingCompany>(
    `SELECT rc.company_id, c.display_name, c.primary_domain, c.aliases, rc.candidate
     FROM run_companies rc JOIN companies c ON c.id = rc.company_id
     WHERE rc.run_id=$1 AND rc.status='pending' ORDER BY rc.position LIMIT $2`,
    [runId, limit],
  );
  return r.rows;
}

export async function pendingCount(db: Db, runId: string): Promise<number> {
  const r = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM run_companies WHERE run_id=$1 AND status='pending'`, [runId]);
  return Number(r.rows[0]?.n ?? 0);
}

export async function setRunCompanyStatus(db: Db, runId: string, companyId: string, status: string, error: string | null) {
  await db.query(`UPDATE run_companies SET status=$3, error=$4, updated_at=now() WHERE run_id=$1 AND company_id=$2`, [
    runId,
    companyId,
    status,
    error,
  ]);
}

export async function updateCompanyProfile(db: Db, id: string, p: { aliases: string[]; hq_city: string; hq_state: string | null }) {
  await db.query(
    `UPDATE companies SET aliases=$2, hq_city=COALESCE(NULLIF($3,''), hq_city), hq_state=COALESCE($4, hq_state), updated_at=now() WHERE id=$1`,
    [id, JSON.stringify(p.aliases), p.hq_city, p.hq_state],
  );
}

// ------------------------------------------------------------------ evidence

/** Postgres text cannot hold NUL bytes, and other control characters are noise: drop them (keep tabs and newlines). */
export function storableText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** Hash of the stored text, so later re-checks can tell whether a page changed. */
export function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Pages are kept forever with their retrieval time: each fetch of a URL is a dated snapshot,
 * never an overwrite. That history is what weekly change detection (Phase 4) compares.
 */
export async function savePage(db: Db, runId: string | null, companyId: string | null, p: Page) {
  await db.query(
    `INSERT INTO pages (id, run_id, company_id, url, registrable_domain, content_type, text, text_status, retrieved_at, source_date, content_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [p.id, runId, companyId, p.url, p.registrable_domain, p.content_type, storableText(p.text), p.text_status, p.retrieved_at, p.source_date, p.text ? contentHash(storableText(p.text)) : null],
  );
}

/** Every dated snapshot stored for one company, newest first, across all runs. */
export async function companyHistory(db: Db, companyId: string) {
  const company = await db.query(`SELECT * FROM companies WHERE id=$1`, [companyId]);
  if (!company.rows[0]) return null;
  const runs = await db.query(
    `SELECT rc.run_id, r.thesis_text, r.created_at, rc.status, rc.result_group, rc.score
     FROM run_companies rc JOIN runs r ON r.id = rc.run_id WHERE rc.company_id=$1 ORDER BY r.created_at DESC`,
    [companyId],
  );
  const snapshots = await db.query(
    `SELECT id, run_id, url, content_type, text_status, retrieved_at, content_hash, length(text)::int AS text_chars
     FROM pages WHERE company_id=$1 ORDER BY retrieved_at DESC`,
    [companyId],
  );
  const events = await db.query(`SELECT * FROM company_events WHERE company_id=$1 ORDER BY detected_at DESC`, [companyId]);
  return { company: company.rows[0], runs: runs.rows, snapshots: snapshots.rows, events: events.rows };
}

export async function saveFacts(db: Db, runId: string, facts: CompanyFact[], financial: FinancialFact[]) {
  await insertMany(
    db,
    "facts",
    {
      id: "text", run_id: "text", company_id: "text", page_id: "text", field: "text", value: "text", ownership_type: "text",
      quote: "text", verification_status: "text", verification_reason: "text",
    },
    facts.map((f) => ({ ...f, run_id: runId })),
  );
  await insertMany(
    db,
    "financial_facts",
    { id: "text", run_id: "text", company_id: "text", data: "jsonb", metric: "text", verification_status: "text" },
    financial.map((f) => ({ id: f.id, run_id: runId, company_id: f.company_id, data: f, metric: f.metric, verification_status: f.verification_status })),
    "ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, verification_status = EXCLUDED.verification_status",
  );
}

/** Drop earlier revenue x margin calculations; a rescore works them out again. */
export async function deleteEstimates(db: Db, runId: string, companyIds: string[]) {
  await db.query(`DELETE FROM financial_facts WHERE run_id=$1 AND company_id = ANY($2::text[]) AND data->>'source_type' = 'our_calculation'`, [runId, companyIds]);
}

export interface Evidence {
  pages: Map<string, Page>;
  facts: CompanyFact[];
  financial: FinancialFact[];
}

/** Stored evidence for the given companies of a run, in three queries however many there are. */
export async function loadEvidence(db: Db, runId: string, companyIds: string[]): Promise<Map<string, Evidence>> {
  const out = new Map<string, Evidence>(companyIds.map((id) => [id, { pages: new Map(), facts: [], financial: [] }]));
  if (!companyIds.length) return out;
  const params = [runId, companyIds];
  const [pages, facts, fin] = await Promise.all([
    db.query<Page & { company_id: string }>(
      `SELECT company_id, id, url, registrable_domain, content_type, text, text_status, retrieved_at, source_date
       FROM pages WHERE run_id=$1 AND company_id = ANY($2::text[])`,
      params,
    ),
    db.query<CompanyFact>(`SELECT * FROM facts WHERE run_id=$1 AND company_id = ANY($2::text[])`, params),
    db.query<{ company_id: string; data: FinancialFact }>(`SELECT company_id, data FROM financial_facts WHERE run_id=$1 AND company_id = ANY($2::text[])`, params),
  ]);
  for (const { company_id, ...p } of pages.rows) out.get(company_id)!.pages.set(p.id, { ...p, retrieved_at: new Date(p.retrieved_at).toISOString() });
  for (const f of facts.rows) out.get(f.company_id)!.facts.push(f);
  for (const f of fin.rows) out.get(f.company_id)!.financial.push(f.data);
  return out;
}

export async function updateFactVerification(db: Db, factId: string, status: string, reason: string | null) {
  await db.query(`UPDATE facts SET verification_status=$2, verification_reason=$3 WHERE id=$1`, [factId, status, reason]);
}

/** The website did not name the company: stop treating it as the company's own domain. */
export async function rejectCompanyDomain(db: Db, companyId: string, domain: string) {
  await db.query(
    `UPDATE companies SET primary_domain=NULL, website_url=NULL,
       identity_keys = identity_keys || jsonb_build_object('rejected_domain', $2::text), updated_at=now() WHERE id=$1`,
    [companyId, domain],
  );
}

export async function getBenchmark(db: Db, industryKey: string): Promise<MarginBenchmark | null> {
  const r = await db.query<MarginBenchmark>(`SELECT * FROM margin_benchmarks WHERE industry_key=$1`, [industryKey]);
  return r.rows[0] ?? null;
}

export async function saveScores(db: Db, runId: string, scores: Array<ScoreResult & { company_id: string }>) {
  await db.query(
    `UPDATE run_companies rc SET result_group=s."group", score=s.total, score_parts=s.parts, missing=s.missing, flags=s.flags,
            group_reason=s.group_reason, updated_at=now()
     FROM jsonb_to_recordset($2::jsonb) AS s(company_id text, "group" text, total int, parts jsonb, missing jsonb, flags jsonb, group_reason text)
     WHERE rc.run_id=$1 AND rc.company_id=s.company_id`,
    [runId, JSON.stringify(scores)],
  );
}

/** Move a merged company's evidence in this run onto the kept company and log it. */
export async function applyMerge(db: Db, runId: string, keptId: string, mergedId: string, matchedKey: string) {
  for (const t of ["pages", "facts", "financial_facts"]) {
    await db.query(`UPDATE ${t} SET company_id=$3 WHERE run_id=$1 AND company_id=$2`, [runId, mergedId, keptId]);
  }
  await db.query(
    `UPDATE financial_facts SET data = jsonb_set(data, '{company_id}', to_jsonb($2::text)) WHERE run_id=$1 AND company_id=$2`,
    [runId, keptId],
  );
  await setRunCompanyStatus(db, runId, mergedId, "skipped", `merged into ${keptId} (${matchedKey})`);
  await db.query(`INSERT INTO merge_log (id, run_id, kept_company_id, merged_company_id, matched_key) VALUES ($1,$2,$3,$4,$5)`, [
    newId("m_"),
    runId,
    keptId,
    mergedId,
    matchedKey,
  ]);
}

export async function doneCompanies(db: Db, runId: string) {
  const r = await db.query<{
    company_id: string;
    display_name: string;
    primary_domain: string | null;
    aliases: string[];
    hq_state: string | null;
    website_url: string | null;
    identity_keys: { rejected_domain?: string };
  }>(
    `SELECT rc.company_id, c.display_name, c.primary_domain, c.aliases, c.hq_state, c.website_url, c.identity_keys
     FROM run_companies rc JOIN companies c ON c.id = rc.company_id WHERE rc.run_id=$1 AND rc.status='done' ORDER BY rc.position`,
    [runId],
  );
  return r.rows;
}

// ------------------------------------------------------------------ views

export async function runView(db: Db, runId: string) {
  const [run, companies, pages, facts, fin, usage] = await Promise.all([
    getRun(db, runId),
    db.query(
      `SELECT rc.company_id, rc.position, rc.status, rc.error, rc.candidate, rc.result_group, rc.score, rc.score_parts, rc.missing,
              rc.flags, rc.group_reason, c.display_name, c.primary_domain, c.website_url, c.hq_city, c.hq_state,
              (s.company_id IS NOT NULL) AS saved
       FROM run_companies rc JOIN companies c ON c.id = rc.company_id
       LEFT JOIN shortlist s ON s.company_id = rc.company_id
       WHERE rc.run_id=$1 ORDER BY rc.position`,
      [runId],
    ),
    db.query(
      `SELECT id, company_id, url, registrable_domain, content_type, text_status, retrieved_at, source_date, length(text)::int AS text_chars
       FROM pages WHERE run_id=$1`,
      [runId],
    ),
    db.query(`SELECT * FROM facts WHERE run_id=$1`, [runId]),
    db.query<{ data: FinancialFact }>(`SELECT data FROM financial_facts WHERE run_id=$1`, [runId]),
    db.query<{ cost: number; search_cost: number; searches: number; fetches: number; input: number; output: number; calls: number }>(
      `SELECT COALESCE(SUM(cost_usd),0)::float AS cost, COALESCE(SUM(search_cost_usd),0)::float AS search_cost,
              COALESCE(SUM(web_search_requests),0)::int AS searches, (SELECT COUNT(*)::int FROM pages WHERE run_id=$1) AS fetches,
              COALESCE(SUM(input_tokens),0)::int AS input, COALESCE(SUM(output_tokens),0)::int AS output, COUNT(*)::int AS calls
       FROM api_usage WHERE run_id=$1`,
      [runId],
    ),
  ]);
  if (!run) return null;
  const u = usage.rows[0];
  return {
    run,
    companies: companies.rows,
    pages: pages.rows,
    facts: facts.rows,
    financial: fin.rows.map((r) => r.data),
    cost: {
      total_usd: Number(u.cost),
      search_usd: Number(u.search_cost),
      token_usd: Number(u.cost) - Number(u.search_cost),
      searches: Number(u.searches),
      fetches: Number(u.fetches),
      input_tokens: Number(u.input),
      output_tokens: Number(u.output),
      calls: Number(u.calls),
    },
  };
}

export async function pageText(db: Db, pageId: string): Promise<{ url: string; text: string; text_status: string } | null> {
  const r = await db.query<{ url: string; text: string; text_status: string }>(`SELECT url, text, text_status FROM pages WHERE id=$1`, [pageId]);
  return r.rows[0] ?? null;
}

export async function listRuns(db: Db) {
  const r = await db.query(
    `SELECT r.id, r.thesis_text, r.status, r.stop_reason, r.created_at, u.email AS started_by,
            (SELECT COUNT(*)::int FROM run_companies rc WHERE rc.run_id=r.id) AS companies,
            EXISTS (SELECT 1 FROM jobs j WHERE j.run_id=r.id AND j.status IN ('queued','running')) AS working
     FROM runs r LEFT JOIN users u ON u.id = r.session_id ORDER BY r.created_at DESC LIMIT 20`,
  );
  return r.rows;
}

export async function shortlistView(db: Db) {
  const r = await db.query(
    `SELECT s.company_id, s.added_at, c.display_name, c.primary_domain, c.website_url, c.hq_city, c.hq_state,
            latest.run_id, latest.result_group, latest.score, latest.group_reason, latest.flags, latest.thesis_text
     FROM shortlist s JOIN companies c ON c.id = s.company_id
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
