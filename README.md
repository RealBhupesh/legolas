# Deal Discovery

Enter an acquisition thesis such as "US HVAC businesses, $2M to $10M EBITDA". The app finds companies on the web, keeps the page text it read, checks every claim against that text in code, and ranks companies with a points breakdown that shows what is known, what is modeled and what is missing.

## Setup

```bash
npm install
cp .env.example .env.local   # then fill in the values
```

| Variable | What it is |
| --- | --- |
| `ANTHROPIC_API_KEY` | API Console key. Usage is billed to that Console account, not a Claude subscription. Set a spend limit in the Console too. |
| `APP_PASSWORD` | Password for the login screen. |
| `SESSION_SECRET` | 32+ random characters used to sign session cookies. |
| `DATABASE_URL` | Optional. If empty, an embedded Postgres (PGlite) is stored in `./.data/pglite`. Only one process can open PGlite at a time, so stop the server before running the CLI scripts. |
| `*_LIMIT*` | Spend and search caps (defaults: $3 and 25 searches per run, $10 and 100 searches per day, 12 companies per run). |

```bash
npm run dev            # http://localhost:3000
npm test               # offline unit tests, no network
npm run seed-demo      # a clearly labeled DEMO run from fixture pages, no API calls
npm run spike -- https://www.some-company.com "Some Company"   # compatibility spike, ~5 billed calls
npm run try-run -- "US HVAC businesses, \$2M to \$10M EBITDA"  # one real batch from the CLI
```

## How a run works

1. **Read thesis** (one tool-free call with structured output) turns the thesis into criteria you can edit: metric, range, currency, geography, required or preferred, and ownership preferences.
2. **Find companies**: a gather call with web search (max 4) and web fetch (max 2), then a tool-free extract call that lists candidates. Up to 12 per run.
3. **Continue (next 3)**: for each company, a gather call fetches the homepage, an about or contact page and one search result. Every fetched page's text is stored. A tool-free extract call returns facts, each with a page id and a verbatim quote.
4. **Verify, dedupe and score** run in plain TypeScript. Claude never produces a score, group or label.

Each request does one bounded batch under a 240-second deadline. Every call checks its worst-case cost against the run and daily caps before it is sent, and writes an `api_usage` row.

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

## Known limits

- PDFs are stored but not read; their figures show as "Can't read format".
- Web fetch does not run JavaScript, so some sites return little text. Those companies are flagged "thin evidence".
- Many private companies publish no financials, so Needs checking is often the largest group. That is an honest result.
- Currency is USD only when the quote shows "$" on a US page. Other currencies are kept as written and never converted.
- Entity matching is a heuristic. On the company's own domain it accepts quotes that don't name another business.
- Dedupe is conservative and runs within a run. There is no manual merge.

## Changes from PLAN.md

- **Scores live on `run_companies`**, not `companies`, because a score depends on the run's criteria. Companies are shared across runs by domain and name.
- **One active batch per run** uses a conditional `UPDATE` lease instead of a transaction-held row lock, so a 240-second batch doesn't hold a database connection.
- **Thinking**: Claude Sonnet 5.5 rejects `thinking: disabled`, so calls send `thinking: {type: "between_tools"}` at effort `low` (extract) or `medium` (gather). That keeps `max_tokens` a bound on visible output.
- **Source types the model suggests** (when code has no rule for a page) are flagged and capped at the 15-point size case, so they can never reach Confirmed match.
- **Embedded PGlite** is the default database so the app runs with no setup. `DATABASE_URL` switches to a regular Postgres.
- **No server-side refusal fallback.** A `refusal` stop counts as a failed extraction, as PLAN.md specifies.
