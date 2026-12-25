/**
 * Raw page text, facts and judgments live in separate tables so every number on screen can
 * be traced back to the stored text it was checked against. Scores live on run_companies
 * because they depend on the run's criteria.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS runs (
  id text PRIMARY KEY,
  session_id text NOT NULL,
  thesis_text text NOT NULL,
  criteria jsonb NOT NULL,
  status text NOT NULL DEFAULT 'running',
  stop_reason text,
  cursor jsonb NOT NULL DEFAULT '{}'::jsonb,
  log jsonb NOT NULL DEFAULT '[]'::jsonb,
  batch_lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS runs_session_created ON runs (session_id, created_at);

CREATE TABLE IF NOT EXISTS companies (
  id text PRIMARY KEY,
  display_name text NOT NULL,
  name_norm text NOT NULL,
  primary_domain text,
  website_url text,
  identity_keys jsonb NOT NULL DEFAULT '{}'::jsonb,
  aliases jsonb NOT NULL DEFAULT '[]'::jsonb,
  hq_city text,
  hq_state text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS companies_domain ON companies (primary_domain);

CREATE TABLE IF NOT EXISTS run_companies (
  run_id text NOT NULL REFERENCES runs(id),
  company_id text NOT NULL REFERENCES companies(id),
  position int NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  error text,
  candidate jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_group text,
  score int,
  score_parts jsonb,
  missing jsonb,
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  group_reason text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, company_id)
);

CREATE TABLE IF NOT EXISTS pages (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES runs(id),
  company_id text REFERENCES companies(id),
  url text NOT NULL,
  registrable_domain text,
  content_type text NOT NULL,
  text text NOT NULL DEFAULT '',
  text_status text NOT NULL,
  retrieved_at timestamptz NOT NULL,
  source_date text
);
CREATE INDEX IF NOT EXISTS pages_run_company ON pages (run_id, company_id);

CREATE TABLE IF NOT EXISTS facts (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES runs(id),
  company_id text NOT NULL REFERENCES companies(id),
  page_id text NOT NULL,
  field text NOT NULL,
  value text NOT NULL,
  ownership_type text,
  quote text NOT NULL,
  verification_status text NOT NULL,
  verification_reason text
);
CREATE INDEX IF NOT EXISTS facts_run_company ON facts (run_id, company_id);

CREATE TABLE IF NOT EXISTS financial_facts (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES runs(id),
  company_id text NOT NULL REFERENCES companies(id),
  data jsonb NOT NULL,
  metric text NOT NULL,
  verification_status text NOT NULL
);
CREATE INDEX IF NOT EXISTS financial_run_company ON financial_facts (run_id, company_id);

CREATE TABLE IF NOT EXISTS margin_benchmarks (
  industry_key text PRIMARY KEY,
  margin_low double precision NOT NULL,
  margin_high double precision NOT NULL,
  source_url text NOT NULL,
  source_date text NOT NULL,
  entered_by text NOT NULL
);

CREATE TABLE IF NOT EXISTS merge_log (
  id text PRIMARY KEY,
  run_id text,
  kept_company_id text NOT NULL,
  merged_company_id text NOT NULL,
  matched_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_usage (
  id text PRIMARY KEY,
  run_id text,
  stage text NOT NULL,
  model text NOT NULL,
  input_tokens int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  cache_tokens int NOT NULL DEFAULT 0,
  web_search_requests int NOT NULL DEFAULT 0,
  web_fetch_requests int NOT NULL DEFAULT 0,
  cost_usd double precision NOT NULL DEFAULT 0,
  search_cost_usd double precision NOT NULL DEFAULT 0,
  outcome text NOT NULL DEFAULT 'ok',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_usage_created ON api_usage (created_at);
CREATE INDEX IF NOT EXISTS api_usage_run ON api_usage (run_id);

CREATE TABLE IF NOT EXISTS shortlist (
  company_id text PRIMARY KEY REFERENCES companies(id),
  added_at timestamptz NOT NULL DEFAULT now()
);

-- Phase 0: accounts, audit trail, background jobs, permanent company history.
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'member',
  password_hash text NOT NULL,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

CREATE TABLE IF NOT EXISTS audit_log (
  id text PRIMARY KEY,
  user_id text,
  action text NOT NULL,
  target_type text,
  target_id text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_created ON audit_log (created_at);

CREATE TABLE IF NOT EXISTS jobs (
  id text PRIMARY KEY,
  kind text NOT NULL,
  run_id text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued',
  run_after timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 3,
  locked_by text,
  locked_until timestamptz,
  last_error text,
  dedupe_key text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS jobs_ready ON jobs (status, run_after);
CREATE INDEX IF NOT EXISTS jobs_run ON jobs (run_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_active_dedupe ON jobs (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id text PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz NOT NULL DEFAULT now(),
  jobs_done int NOT NULL DEFAULT 0
);

-- Dated, evidence-backed events about a company (sale-readiness signals start in Phase 3).
CREATE TABLE IF NOT EXISTS company_events (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  kind text NOT NULL,
  occurred_at timestamptz,
  detected_at timestamptz NOT NULL DEFAULT now(),
  source_url text,
  page_id text,
  quote text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  verification_status text NOT NULL DEFAULT 'unverified'
);
CREATE INDEX IF NOT EXISTS company_events_company ON company_events (company_id, detected_at);

ALTER TABLE companies ADD COLUMN IF NOT EXISTS first_seen_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE companies ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE pages ADD COLUMN IF NOT EXISTS content_hash text;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS stop_requested boolean NOT NULL DEFAULT false;

-- Phase 1: the whole market from public records.
-- Raw records from outside sources, append-only: a new row only when a record's content changes,
-- so history (for example a license changing hands) is kept for later change detection.
CREATE TABLE IF NOT EXISTS source_records (
  id text PRIMARY KEY,
  source text NOT NULL,
  external_id text NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  content_hash text NOT NULL,
  data jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS source_records_lookup ON source_records (source, external_id, fetched_at);

-- Which company each outside record belongs to, and why.
CREATE TABLE IF NOT EXISTS company_sources (
  source text NOT NULL,
  external_id text NOT NULL,
  company_id text NOT NULL REFERENCES companies(id),
  match_basis text NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, external_id)
);
CREATE INDEX IF NOT EXISTS company_sources_company ON company_sources (company_id);

CREATE TABLE IF NOT EXISTS market_members (
  market text NOT NULL,
  company_id text NOT NULL REFERENCES companies(id),
  added_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (market, company_id)
);

ALTER TABLE companies ADD COLUMN IF NOT EXISTS county text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS zip text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS formed_on date;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS entity_type text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS naics text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS market_key text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS website_checked_at timestamptz;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS website_match jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS companies_market_key ON companies (market_key) WHERE market_key IS NOT NULL;
-- Derived from identity_keys by Postgres itself, so the Market list filters and sorts without parsing JSON.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS sole_proprietor boolean
  GENERATED ALWAYS AS (COALESCE((identity_keys->>'sole_proprietor')::boolean, false)) STORED;
CREATE INDEX IF NOT EXISTS companies_name_norm ON companies (name_norm);
CREATE INDEX IF NOT EXISTS run_companies_company ON run_companies (company_id);
ALTER TABLE pages ALTER COLUMN run_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS pages_company_url ON pages (company_id, url, retrieved_at);

-- Phase 2: size estimates. Never facts: a separate tier, always a range with its method.
CREATE TABLE IF NOT EXISTS size_estimates (
  company_id text PRIMARY KEY REFERENCES companies(id),
  method text NOT NULL,
  confidence text NOT NULL,
  revenue_low double precision NOT NULL,
  revenue_high double precision NOT NULL,
  payroll double precision,
  employees integer,
  basis_year integer,
  detail jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS size_estimates_revenue ON size_estimates (revenue_low, revenue_high);
CREATE TABLE IF NOT EXISTS size_models (
  id text PRIMARY KEY,
  market text NOT NULL,
  fitted_at timestamptz NOT NULL DEFAULT now(),
  n_train integer NOT NULL,
  n_test integer NOT NULL,
  within_50 double precision NOT NULL,
  baseline_within_50 double precision NOT NULL,
  range_coverage double precision NOT NULL,
  passed boolean NOT NULL,
  detail jsonb NOT NULL
);

-- Deal pipeline: every shortlisted company sits in one stage and may have an owner.
ALTER TABLE shortlist ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'new';
ALTER TABLE shortlist ADD COLUMN IF NOT EXISTS owner_id text REFERENCES users(id);
ALTER TABLE shortlist ADD COLUMN IF NOT EXISTS stage_at timestamptz NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS company_notes (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  user_id text NOT NULL REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_notes_company ON company_notes (company_id, created_at);
-- Named Market filters, shared by the whole team.
CREATE TABLE IF NOT EXISTS saved_views (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  name text NOT NULL,
  query text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_events_detected ON company_events (detected_at DESC);

-- Public-record signs that an owner may be open to a sale. Recomputed as a whole, never edited.
CREATE TABLE IF NOT EXISTS sale_signals (
  company_id text PRIMARY KEY REFERENCES companies(id),
  score int NOT NULL,
  tier text,
  signals jsonb NOT NULL,
  caution text,
  tier_since timestamptz NOT NULL,
  computed_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sale_signals_score ON sale_signals (score DESC) WHERE tier IS NOT NULL;

-- Weekly updates: one per week for the whole team, and who each one has reached.
CREATE TABLE IF NOT EXISTS digests (
  id text PRIMARY KEY,
  slot timestamptz NOT NULL UNIQUE,
  period_from timestamptz NOT NULL,
  period_to timestamptz NOT NULL,
  content jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS digest_deliveries (
  digest_id text NOT NULL REFERENCES digests(id),
  target text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (digest_id, target)
);
CREATE TABLE IF NOT EXISTS app_state (key text PRIMARY KEY, value jsonb NOT NULL);
ALTER TABLE users ADD COLUMN IF NOT EXISTS weekly_email boolean NOT NULL DEFAULT false;
-- Raised when a password changes, which ends every session signed in before that.
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version int NOT NULL DEFAULT 1;
-- Only a hash of each reset link is stored, so reading this table does not let anyone in.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL
);

-- Several markets. What a license says belongs to the company's place in that market, so one firm
-- can hold licenses in two trades. Databases from before keep their Texas HVAC details.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS licenses jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS holders jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS classes jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS license_count int NOT NULL DEFAULT 0;
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS expires_on date;
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS licensed_since date;
WITH moved AS (
  UPDATE companies SET identity_keys = identity_keys - 'market' - 'tx_ac_licenses' - 'tx_ac_license_holders' - 'tx_ac_classes' - 'tx_ac_expires',
         market_key = 'tx|' || substr(market_key, 9)
  WHERE market_key LIKE 'tx-hvac|%' RETURNING id
)
UPDATE market_members m SET licenses = COALESCE(k.v->'tx_ac_licenses', '[]'::jsonb), holders = COALESCE(k.v->'tx_ac_license_holders', '[]'::jsonb),
       classes = COALESCE(k.v->'tx_ac_classes', '[]'::jsonb), license_count = jsonb_array_length(COALESCE(k.v->'tx_ac_licenses', '[]'::jsonb)),
       expires_on = (k.v->>'tx_ac_expires')::date
FROM moved JOIN LATERAL (SELECT c.identity_keys AS v FROM companies c WHERE c.id = moved.id) k ON true
WHERE m.company_id = moved.id AND m.market = 'tx-hvac';
-- Lists people bring in, contacts and next steps, and what has been sent to a CRM.
CREATE TABLE IF NOT EXISTS lists (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS list_members (
  list_id text NOT NULL REFERENCES lists(id),
  company_id text NOT NULL REFERENCES companies(id),
  position int NOT NULL,
  website text,
  basis text,
  PRIMARY KEY (list_id, company_id)
);
CREATE INDEX IF NOT EXISTS companies_name ON companies (name_norm);
CREATE TABLE IF NOT EXISTS contacts (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  title text,
  email text,
  phone text,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contacts_company ON contacts (company_id, created_at);
ALTER TABLE shortlist ADD COLUMN IF NOT EXISTS next_step text;
ALTER TABLE shortlist ADD COLUMN IF NOT EXISTS due_on date;
CREATE TABLE IF NOT EXISTS crm_links (
  provider text NOT NULL,
  kind text NOT NULL,
  local_id text NOT NULL,
  external_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, kind, local_id)
);
DROP INDEX IF EXISTS companies_market_order;
ALTER TABLE companies DROP COLUMN IF EXISTS license_count;
-- Copies of company details, so one index holds the Market's default order. Refreshed by each import.
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE market_members ADD COLUMN IF NOT EXISTS started_on date;
UPDATE market_members m SET name = c.display_name, started_on = COALESCE(c.formed_on, m.licensed_since) FROM companies c WHERE c.id = m.company_id AND m.name IS NULL;
CREATE INDEX IF NOT EXISTS market_members_order ON market_members (market, license_count DESC, started_on, name, company_id) WHERE active;
CREATE INDEX IF NOT EXISTS market_members_company ON market_members (company_id);
-- Messages people sent to owners, and what came of them.
CREATE TABLE IF NOT EXISTS outreach (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  user_id text NOT NULL REFERENCES users(id),
  channel text NOT NULL,
  to_name text,
  subject text NOT NULL,
  body text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  outcome text,
  outcome_at timestamptz
);
CREATE INDEX IF NOT EXISTS outreach_company ON outreach (company_id, sent_at DESC);
-- For finding companies that share a phone, an address or a license holder.
CREATE INDEX IF NOT EXISTS companies_phone ON companies (phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS companies_address ON companies (zip, address) WHERE address IS NOT NULL;
CREATE INDEX IF NOT EXISTS market_members_holders ON market_members USING gin (holders jsonb_path_ops);
`;
