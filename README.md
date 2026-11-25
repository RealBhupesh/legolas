# Deal Discovery

Enter an acquisition thesis such as "US HVAC businesses, $2M to $10M EBITDA". The app finds companies on the web, keeps the page text it read, checks every claim against that text in code, and ranks companies with a points breakdown that shows what is known, what is modeled and what is missing.

## Setup

```bash
npm install
cp .env.example .env.local   # then fill in the values
```

| Variable | What it is |
| --- | --- |
| `GROQ_API_KEY` | Groq key (console.groq.com/keys). Runs OpenAI's open-weight models `openai/gpt-oss-120b` (fact extraction) and `openai/gpt-oss-20b` (thesis, search queries, candidate list). |
| `GROQ_TPM_LIMIT` | Your Groq key's tokens-per-minute limit (default 8000, the free tier). Each prompt is cut to fit it, and below 30,000 companies are processed one at a time. A higher tier lets the model read more of each page. |
| `TAVILY_API_KEY` | Tavily key (app.tavily.com) for web search, plus extract as a fallback when a site blocks our fetcher. Free tier: 1,000 credits a month. |
| `APP_PASSWORD` | Password for the login screen. |
| `SESSION_SECRET` | 32+ random characters used to sign session cookies. |
| `DATABASE_URL` | Optional. If empty, an embedded Postgres (PGlite) is stored in `./.data/pglite`. Only one process can open PGlite at a time, so stop the server before running the CLI scripts. |
| `*_LIMIT*` | Spend and search caps (defaults: $3 and 25 searches per run, $10 and 100 searches per day, 12 companies per run). A full 12-company run is roughly 16 searches (about $0.13 at pay-as-you-go) plus well under $0.10 of Groq tokens. |

```bash
npm run dev            # http://localhost:3000
npm test               # offline unit tests, no network
npm run seed-demo      # a clearly labeled DEMO run from fixture pages, no API calls
npm run spike -- https://www.some-company.com "Some Company"   # compatibility spike, a few cents
npm run try-run -- "US HVAC businesses, \$2M to \$10M EBITDA"  # one real batch from the CLI
npm run full-run -- "Texas commercial landscaping, \$5M-20M revenue"  # every batch until done or a limit stops it
```

## How a run works

1. **Read thesis**: one gpt-oss-20b call with strict JSON-schema output turns the thesis into criteria you can edit: metric, range, currency, geography, required or preferred, and ownership preferences.
2. **Find companies**: gpt-oss-20b writes up to 4 search queries, the code runs them on Tavily (1 credit each), and gpt-oss-20b picks candidates from the result list. Up to 12 per run. A website no search result points to stays "unconfirmed" until it is fetched.
3. **Continue (next 3)**: for each company the **code** fetches the homepage and one about or contact page linked from it, runs one Tavily search for `"<name>" revenue OR EBITDA OR acquired`, and fetches the first result that names the company. If a site blocks the fetcher or returns almost no text, Tavily extract is tried for that URL. Every page's text is stored. gpt-oss-120b then reads the stored text (12,000 characters per page) and returns facts, each with a page id and a verbatim quote.
4. **Verify, dedupe and score** run in plain TypeScript. The model never produces a score, group or label.

Each request does one bounded batch under a 240-second deadline. Every model call and search checks its worst-case cost against the run and daily caps before it is sent, and writes an `api_usage` row.

The fetcher only opens public http(s) addresses. It rejects private, loopback and link-local IPs on every redirect, and stops after 15 seconds or 2 MB.

## Verification

A fact passes only if the stored page text supports it. Checks run in order and stop at the first failure:

1. The cited page was fetched in this run (`no_page`).
2. The page is HTML or text. PDFs are `unsupported_format`.
3. The quote appears in the page text after normalizing case, whitespace, quotes and dashes (`quote_not_found`).
4. A number parsed from the quote equals the claimed value within 1% (`value_mismatch`).
5. The quote or its sentence names the claimed metric and no other (`metric_mismatch`). "Cash flow" counts as SDE only on broker listings.
6. The quote or its sentence names the company, or the page is on the company's own domain and names no other business (`entity_mismatch`).

A pass is shown as **Source states**, never "true". Search snippets never verify anything.

## Scoring

| Part | Max | How |
| --- | --- | --- |
| Size | 35 | 35 for a reported (company site or attributed news), current (annual or TTM, within 3 years, no conflict) figure for the thesis metric inside the range. 15 if in range but stale, undated, run-rate, unstated period, conflicting or straddling. 12 for our revenue × sourced margin estimate (EBITDA theses only, and only with a `margin_benchmarks` row). 10 for a third-party or broker figure. Otherwise 0. |
| Industry | 25 | A verified service or description quote from the company's own site matches a keyword (25) or only an adjacent keyword (12). |
| Location | 15 | Verified HQ in the target area (15), or a verified operating location there (8). |
| Evidence | 15 | Distinct domains holding verified facts: 3+ = 15, 2 = 9, 1 = 4. |
| Ownership | 10 | Your setting for the verified ownership type: preferred 10, neutral 5, avoid 0. Exclude moves the company to Outside criteria. |

Only `source_states` facts earn points. Groups: **Confirmed match** (35-point size case only), **Possible match** (12 or 10), **Needs checking**, **Outside criteria** (a current reported figure out of range, a verified HQ outside a required geography, or an excluded ownership type).

`margin_benchmarks` starts empty. Add a row by hand only from a published benchmark, with its source URL and date:

```sql
INSERT INTO margin_benchmarks VALUES ('hvac', 0.08, 0.12, 'https://…', '2025-06-01', 'your name');
```

## What live runs showed (25 November 2026)

| Thesis | Companies | Groups | Cost |
| --- | --- | --- | --- |
| US HVAC, $2M–10M EBITDA | 12 | 12 needs checking | $0.16 |
| Texas commercial landscaping, $5M–20M revenue | 12 | 11 needs checking, 1 outside (Florida HQ) | $0.14 |
| Midwest specialty food distributors, $10M–50M revenue | 11 | 10 needs checking, 1 possible (Owler estimate) | $0.14 |

No company reached Confirmed match: none of these small private firms publishes a current figure in range. Every figure shown as "Source states" was checked by hand against its stored page text. A constrained run confirmed that a deadline marks the run `partial` and a search cap marks it `limited`, with finished companies kept and the rest left pending. `REQUEST_DEADLINE_MS` overrides the 240-second deadline for that kind of test.

A website only counts as a company's own domain if its homepage names the company. In testing, the candidate step guessed couple.com (a dating app) for a Chicago produce wholesaler. That pairing is now rejected and flagged, and the site's text no longer counts as company-reported.

## Known limits

- PDFs are stored but not read; their figures show as "Can't read format".
- The fetcher does not run JavaScript, so some sites return little text even after the Tavily fallback. Those companies are flagged "thin evidence".
- On Groq's free tier (8,000 tokens per minute) the model sees roughly 12,000 characters of page text per company, split across its pages, and batches run one company at a time with waits for the rate limit. A Developer-tier key with `GROQ_TPM_LIMIT` raised lets it read up to 12,000 characters per page and run 3 companies at once.
- The address check runs before each request, but Node's fetch resolves DNS again, so a hostile DNS server could still swap addresses between the two (DNS rebinding). Run it on a host with no sensitive internal services.
- robots.txt is not consulted.
- Many private companies publish no financials, so Needs checking is often the largest group. That is an honest result.
- Currency is USD only when the quote shows "$" on a US page. Other currencies are kept as written and never converted.
- Entity matching is a heuristic. On the company's own domain it accepts quotes that don't name another business.
- Dedupe is conservative and runs within a run. There is no manual merge.

## Changes from PLAN.md

- **Scores live on `run_companies`**, not `companies`, because a score depends on the run's criteria. Companies are shared across runs by domain and name.
- **One active batch per run** uses a conditional `UPDATE` lease instead of a transaction-held row lock, so a 240-second batch doesn't hold a database connection.
- **Groq and Tavily instead of Claude's web tools.** gpt-oss on Groq cannot fetch pages, and its built-in browser search returns snippets, not URLs, and cannot be combined with structured outputs. So search goes to Tavily and the code fetches pages itself. Verification is unchanged: it still checks quotes against text the code fetched and stored. The plan's Claude-specific spike checks (forced `tool_choice`, structured output alongside web search) are replaced by a Groq equivalent: browser search plus `response_format` should return 400.
- **Reasoning**: gpt-oss reasoning tokens count against `max_completion_tokens`, so those limits are larger than in PLAN.md (parse 3,000, extract 10,000). Reasoning text is not requested (`include_reasoning: false`). Extraction runs at `reasoning_effort: medium`, other calls at `low`.
- **Source types the model suggests** (when code has no rule for a page) are flagged and capped at the 15-point size case, so they can never reach Confirmed match.
- **Embedded PGlite** is the default database so the app runs with no setup. `DATABASE_URL` switches to a regular Postgres.
- **Refusals and schema failures** (Groq returns HTTP 400 when output fails the strict schema) count as a failed extraction, as PLAN.md specifies.
