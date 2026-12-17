export const METRICS = ["revenue", "ebitda", "sde", "net_income"] as const;
export type Metric = (typeof METRICS)[number];

export const PERIOD_TYPES = ["annual", "ttm", "run_rate", "quarterly", "unspecified"] as const;
export type PeriodType = (typeof PERIOD_TYPES)[number];

export const SOURCE_TYPES = [
  "company_reported",
  "news_report",
  "third_party_estimate",
  "broker_listing",
  "our_calculation",
  "unknown",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export type VerificationStatus = "source_states" | "unverified" | "unsupported_format" | "unknown";
export type VerificationReason =
  | "no_page"
  | "unsupported_format"
  | "quote_not_found"
  | "value_mismatch"
  | "partial_money_quote"
  | "metric_mismatch"
  | "ambiguous_metric"
  | "entity_mismatch";

export const OWNERSHIP_TYPES = [
  "independent",
  "pe_backed",
  "vc_backed",
  "subsidiary",
  "public",
  "employee_owned",
  "unknown",
] as const;
export type OwnershipType = (typeof OWNERSHIP_TYPES)[number];

export const OWNERSHIP_PREFS = ["preferred", "neutral", "avoid", "exclude"] as const;
export type OwnershipPref = (typeof OWNERSHIP_PREFS)[number];

export const FACT_FIELDS = [
  "description",
  "service",
  "hq_address",
  "operating_location",
  "phone",
  "ownership",
] as const;
export type FactField = (typeof FACT_FIELDS)[number];

export type TextStatus = "ok" | "unsupported_format" | "empty" | "error";

export interface Page {
  id: string;
  url: string;
  registrable_domain: string | null;
  content_type: string;
  text: string;
  text_status: TextStatus;
  retrieved_at: string;
  source_date: string | null;
}

export interface Criteria {
  industry_key: string;
  industry_keywords: string[];
  synonyms: string[];
  adjacent_keywords: string[];
  geography: {
    description: string;
    country: string; // ISO-2, "" when not stated
    states: string[]; // US state codes; empty means anywhere in country
  };
  geography_required: boolean;
  size_metric: Metric;
  size_min: number | null;
  size_max: number | null;
  currency: string;
  size_required: boolean;
  ownership: Record<OwnershipType, OwnershipPref>;
}

/** Minimal identity used by verify, dedupe and score. */
export interface CompanyIdentity {
  id: string;
  display_name: string;
  aliases: string[];
  primary_domain: string | null;
}

export interface CompanyFact {
  id: string;
  company_id: string;
  page_id: string;
  field: FactField;
  value: string;
  ownership_type: OwnershipType | null;
  quote: string;
  verification_status: VerificationStatus;
  verification_reason: VerificationReason | null;
}

export interface FinancialFact {
  id: string;
  company_id: string;
  entity_name_in_source: string;
  metric: Metric;
  adjusted: boolean;
  value_low: number;
  value_high: number;
  currency: string; // ISO code or "unknown"
  original_text: string;
  period_type: PeriodType;
  fiscal_year: number | null;
  as_of_date: string | null;
  source_date: string | null;
  source_type: SourceType;
  source_type_suggested: SourceType | null;
  source_type_from_model: boolean;
  page_id: string | null;
  source_url: string | null;
  quote: string;
  verification_status: VerificationStatus;
  verification_reason: VerificationReason | null;
  stale: boolean;
  undated: boolean;
  conflict: boolean;
  /** Only for our_calculation rows. */
  derivation: Derivation | null;
}

export interface Derivation {
  formula: string;
  revenue_fact_id: string;
  revenue_low: number;
  revenue_high: number;
  revenue_source_url: string | null;
  margin_low: number;
  margin_high: number;
  benchmark_source_url: string;
  benchmark_source_date: string;
}

export interface MarginBenchmark {
  industry_key: string;
  margin_low: number;
  margin_high: number;
  source_url: string;
  source_date: string;
  entered_by: string;
}

/** A size estimate expressed in the thesis's metric. Never a fact: its own scoring tier. */
export interface EstimatedSize {
  metric: "revenue" | "ebitda" | "sde" | "net_income";
  low: number;
  high: number;
  currency: string;
  /** e.g. "PPP loan payroll (2019–20) ÷ industry payroll share" */
  method: string;
  /** How the run's company was linked to the market record. */
  basis: string;
}

export type ResultGroup = "confirmed" | "possible" | "needs_checking" | "outside";

export interface ScorePart {
  key: "size" | "industry" | "location" | "evidence" | "ownership";
  label: string;
  points: number;
  max: number;
  reason: string;
  link: string | null;
}

export interface MissingItem {
  part: ScorePart["key"];
  points_at_stake: number;
  text: string;
}

export interface ScoreResult {
  group: ResultGroup;
  total: number;
  parts: ScorePart[];
  missing: MissingItem[];
  flags: string[];
  group_reason: string;
}
