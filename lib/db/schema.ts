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
`;
