# Legolas

Enter an acquisition thesis such as "US HVAC businesses, $2M to $10M EBITDA". The app finds companies on the web, keeps the page text it read, checks every claim against that text in code, and ranks companies with a points breakdown that shows what is known, what is modeled and what is missing.

![A finished run: companies grouped by how well their evidence fits, each with its figure, score and next step](docs/run.png)

*Screenshots use made-up companies.*

![Texas contractors ranked by sale signals](docs/market.png)

## Try it

```bash
npm install
npm run demo      # http://localhost:3000, then "Open the demo"
```

No keys, no setup: sample companies, a finished run, a pipeline and a weekly update, all made up. It keeps its own database in `.data/demo`. New searches need the keys below.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/RealBhupesh/legolas)

The button makes a web server and a Postgres database from `render.yaml`, on free plans meant for a trial: the app sleeps when nobody uses it, so the Monday refresh won't run, and Render deletes free databases after 30 days. This setup hasn't been run on Render yet.

## What's in the app

- **New search** (`/`): describe what you want to buy, check the criteria that were read from it, then start. **Reuse** on any run starts a new one from the same criteria without paying to read the thesis again.
- **Run** (`/runs/<id>`): results fill in as each company is checked, beside a live activity log and the cost so far. Click a company for its evidence; `j` and `k` move to the next and previous one, `Esc` closes.
- **Market** (`/market`): licensed HVAC, electrical, plumbing and roofing contractors in Texas, Washington and Oregon, one market at a time, with filters kept in the address so a view can be shared as a link. Save a filter as a named view for the whole team, or export every match to CSV. **Changes** lists what each license refresh found: new firms, lapsed firms, licenses that moved to another company, and new license holders. **Coverage** shows what the data does and doesn't include.
- **Company** (`/companies/<id>`): one page with the public record, size estimate, score, evidence, team notes and history.
- **Lists** (`/lists`): bring in companies you already have, from a CSV file or pasted rows. Each is matched to the public record where the match is certain, and a run can check the whole list.
- **Pipeline** (`/shortlist`): starred companies on a board (New, Researching, Contacted, In talks, Passed) or in a table, each with an owner and a next step with its due date. Company pages keep contacts, draft a first email or letter to the owner from public records, and track replies. Legolas never sends them: you do, from your own mailbox. A company that says no can't be written to again. The pipeline can be exported or [sent to HubSpot](#hubspot).
- **Company pages** also show firms that share a phone number, address or license holder, the most similar firms nearby, and print as a brief.
- **Updates** (`/updates`): every Monday, what changed for your pipeline and which next steps are due and which companies newly show strong sale signals. Can also go to Slack and email.
- **⌘K / Ctrl+K**: jump to any company, run or page, or start a search from what you typed.

Light and dark themes follow the system unless you pick one at the bottom of the sidebar. The product name is one constant in `lib/brand.ts`.

![The pipeline board](docs/pipeline.png)

## Setup

```bash
npm install
cp .env.example .env.local   # then fill in the values
```

| Variable | What it is |
| --- | --- |
| `AI_PROVIDER` | Optional: `groq` (default), `openai`, `anthropic` or `local`. See [Choosing a model](#choosing-a-model). |
| `GROQ_API_KEY` | Groq key (console.groq.com/keys). Runs OpenAI's open-weight models `openai/gpt-oss-120b` (fact extraction) and `openai/gpt-oss-20b` (thesis, search queries, candidate list). |
| `GROQ_TPM_LIMIT` | Your Groq key's tokens-per-minute limit (default 8000, the free tier). Each prompt is cut to fit it, and below 30,000 companies are processed one at a time. A higher tier lets the model read more of each page. |
| `TAVILY_API_KEY` | Tavily key (app.tavily.com) for web search, plus extract as a fallback when a site blocks our fetcher. Free tier: 1,000 credits a month. |
| `APP_PASSWORD` | Used once: while no accounts exist, signing in with any email and this password creates the first admin account. After that, people sign in with their own email and password. |
| `SESSION_SECRET` | 32+ random characters used to sign session cookies. |
| `DATABASE_URL` | Optional. If empty, an embedded Postgres (PGlite) is stored in `./.data/pglite`. Only one process can open PGlite at a time, so stop the server before running the CLI scripts. |
| `WORKER_MODE` | Optional. `inline` runs the background worker inside the web server; `external` expects `npm run worker` as its own process. Default: `inline` with PGlite, `external` with `DATABASE_URL`. |
| `APP_URL`, `SLACK_WEBHOOK_URL`, `SMTP_URL`, `EMAIL_FROM` | Optional. Where the weekly update is sent, and the address its links use. See [Weekly updates](#weekly-updates). |
| `HUBSPOT_ACCESS_TOKEN` | Optional. Shows **Send to HubSpot** in the pipeline. See [HubSpot](#hubspot). |
| `DEMO_MODE` | Optional. `readonly` fills an empty database with made-up data and refuses every change, for a public demo. `open` allows changes (`npm run demo` uses it). Leave empty for real work. |
| `BROWSER_PATH` | Optional. A Chrome or Chromium program, used to open pages that send nothing without JavaScript. It reaches the web only through a proxy that refuses private addresses. Chrome's own sandbox stays on unless `BROWSER_NO_SANDBOX=1`, which some containers need. |
| `DATABASE_POOL_SIZE` | Optional. Postgres connections per process (default 5). |
| `*_LIMIT*` | Spend and search caps (defaults: $3 and 25 searches per run, $10 and 100 searches per day, 12 companies per run). A full 12-company run is roughly 16 searches (about $0.13 at pay-as-you-go) plus well under $0.10 of Groq tokens. |

```bash
npm run dev            # http://localhost:3000
npm test               # offline unit tests, no network
npm run demo           # the app with made-up data, no keys needed
npm run spike -- https://www.some-company.com "Some Company"   # compatibility spike, a few cents
npm run try-run -- "US HVAC businesses, \$2M to \$10M EBITDA"  # one real batch from the CLI
npm run full-run -- "Texas commercial landscaping, \$5M-20M revenue"  # every batch until done or a limit stops it
npm run worker         # standalone background worker (needs DATABASE_URL)
NEW_USER_PASSWORD='…' npm run user:add -- --email you@firm.com --role admin   # add an account from the CLI
```

Two offline benchmarks, with made-up data and no network: `npm run bench:market` (import and list 20,500 licenses) and `npm run bench:rescore` (re-verify and re-score a batch).

`npm run bench:accuracy` scores website matching on 227 real cases. On names and places alone, 88% of the sites it accepts are right and it finds 81% of the companies' own sites; license and phone numbers settle most of the rest. The test suite fails if a change makes either worse. [benchmark/README.md](benchmark/README.md) says where the answers come from and what this doesn't measure.

### Choosing a model

Groq is the default because it has a free tier. The checks that matter run in code against stored page text, so the app works the same with any model that can answer in a strict JSON schema; a better model finds more facts.

| `AI_PROVIDER` | Also set |
| --- | --- |
| `groq` | `GROQ_API_KEY`, and `GROQ_TPM_LIMIT` on a paid tier |
| `openai` | `OPENAI_API_KEY`, `AI_MODEL`. `AI_REASONING=off` for a model that doesn't accept a reasoning effort. `AI_BASE_URL` for another service with the same API |
| `anthropic` | `ANTHROPIC_API_KEY`, `AI_MODEL`. `AI_REASONING=off` for a model that doesn't accept an effort setting |
| `local` | `AI_BASE_URL` (Ollama: `http://localhost:11434/v1`), `AI_MODEL`, and `AI_API_KEY` if the server wants one. No company text leaves your machine for the model; web search still uses Tavily. Slow machines get up to 10 minutes a call (`AI_TIMEOUT_MS`) |

- `AI_LIGHT_MODEL` is an optional cheaper model for reading the thesis, writing searches and picking candidates.
- `AI_PRICE=<input>/<output>` (USD per million tokens, and `AI_LIGHT_PRICE` for the light model) makes costs and spend caps exact. Without it, an unknown paid model counts as $10/$50, so the caps stop a run early rather than late. Local models count as free.
- `AI_TPM_LIMIT` is your key's tokens per minute, or a local model's context size (defaults: 8,000 Groq, 200,000 OpenAI and Anthropic, 16,000 local). Prompts are cut to fit it.

Check a new setup with `npm run spike`.

## Accounts

The first sign-in creates the first admin (see `APP_PASSWORD`). Admins add teammates on the **Admin** page with a starting password of 12+ characters, set each person's role (Admin or Member) and can turn anyone's access off. A turned-off account is locked out on its next request, even with an open session. The app never lets you remove the last active admin. Sign-in allows 10 tries per email per 15 minutes on each web process. Passwords are stored as salted scrypt hashes.

The Admin page also shows the activity log: sign-ins (including failed ones), runs started, stopped and continued, pipeline changes, notes, saved views, exports and account changes, with who did each and when.

## How a run works

1. **Read thesis**: one light-model call with strict JSON-schema output turns the thesis into criteria you can edit: metric, range, currency, geography, required or preferred, and ownership preferences.
2. **Find companies**: the light model writes up to 4 search queries, the code runs them on Tavily (1 credit each), and it picks candidates from the result list. Up to 12 per run. A website no search result points to stays "unconfirmed" until it is fetched.
3. **Continue (next 3)**: for each company the **code** fetches the homepage and one about or contact page linked from it, runs one Tavily search for `"<name>" revenue OR EBITDA OR acquired`, and fetches the first result that names the company. If a site blocks the fetcher or returns almost no text, Tavily extract is tried for that URL. Every page's text is stored. The main model then reads the stored text (12,000 characters per page) and returns facts, each with a page id and a verbatim quote.
4. **Verify, dedupe and score** run in plain TypeScript. The model never produces a score, group or label.

Runs happen in the background. Starting a run or pressing Continue puts a job in the `jobs` table and returns at once; a worker claims it, does one bounded batch, and queues the next batch until no companies are left, a limit stops the run, or someone presses **Stop** (the companies being checked at that moment are finished first). Closing the browser doesn't stop a run. Each run has at most one job waiting or running. If a worker dies mid-batch, its lease runs out and another worker picks the job up; a job that keeps failing is retried with growing waits and marked failed after 3 tries, which the run page and the Admin page show.

If the model writes fewer than 4 search queries, code adds queries built from the thesis's service words and places, so every discovery round runs its full set of searches.

Each batch runs under a 240-second deadline. Every model call and search checks its worst-case cost, plus that of calls still in flight in the same process, against the run and daily caps before it is sent, and writes an `api_usage` row. Several worker processes can still pass the same check at the same moment, so leave a little headroom in the caps if you run more than one.

The fetcher only opens public http(s) addresses. It rejects private, loopback and link-local IPs on every redirect, and stops after 15 seconds or 2 MB.

## Verification

A fact passes only if the stored page text supports it. Checks run in order and stop at the first failure:

1. The cited page was fetched in this run (`no_page`).
2. The page's text could be read. A scanned PDF or another file type is `unsupported_format`.
3. The quote appears in the page text after normalizing case, whitespace, quotes and dashes (`quote_not_found`).
4. A complete money figure in the quote equals the claimed value within 1% (`value_mismatch`). A matching substring that cuts off digits, a scale, a currency/sign or a range endpoint is not evidence (`partial_money_quote`).
5. The quote or its sentence names the claimed metric (`metric_mismatch` otherwise). Mixed-metric evidence is left unverified (`ambiguous_metric`) unless the quote isolates one metric and directly ties it to the figure, e.g. "EBITDA of $4M". "Cash flow" counts as SDE only on broker listings.
6. The quote or its sentence names the company, or the page is on the company's own domain and names no other business (`entity_mismatch`).

A pass is shown as **Source states**, never "true". Search snippets never verify anything. An amount can pass without a verified reporting period. A proposed fiscal year or period-end date must be explicit and unambiguous in the same quote or enclosing statement. The publication date is kept as provenance but never makes an undated result current.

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

**A small model on an ordinary machine (25 December 2026).** We ran ten real contractors from a list with Qwen2.5 3B on four CPU cores, without web search. All ten finished in 42 minutes at no cost. None of the ten sites states its revenue, and the model still reported 13 revenue or profit figures ("$59 tune up offer" became revenue of $59K–$147K). The checks rejected all 13. A model this small is fine for trying Legolas; use a stronger one for real work.

## The markets

The **Market** page lists every company holding a current state license, so a search starts from the whole market instead of whatever a web search happens to return. **Switch market** moves between them. Each is built from free public data:

| Market | Source | Companies on 24 December 2026 | Also gives |
| --- | --- | --- | --- |
| Texas HVAC | TDLR A/C contractor licenses (data.texas.gov `7358-krk7`) | 19,710 | license holder, class (A: unlimited, B: up to 25 tons) |
| Texas electrical | TDLR electrical contractor licenses (same file) | 13,972 | phone, address |
| Washington HVAC | L&I contractors with an HVAC specialty (data.wa.gov `m8qx-ubtq`) | 1,192 | principal, phone, address, first licensed date |
| Washington electrical | L&I electrical contractor licenses (same file) | 4,731 | principal, phone, address, first licensed date |
| Oregon HVAC | Building Codes Division, HVAC/R maintenance licenses (data.oregon.gov `vhbr-cuaq`) | 492 | address; phone, start date and responsible person from the Construction Contractors Board (`g77e-6bhs`) where name and zip match one registration |
| Oregon electrical | Building Codes Division, electrical contractor licenses (same files) | 1,455 | same |
| Washington plumbing | L&I plumbing contractor licenses (same file as Washington HVAC) | 2,031 | principal, phone, address, first registration date |
| Washington roofing | L&I contractors with a roofing specialty (same file) | 532 | same |
| Oregon plumbing | Building Codes Division, plumbing contractor licenses (same files as Oregon HVAC) | 2,041 | same as Oregon HVAC |

The Washington and Oregon HVAC lists, and Washington roofing, are incomplete. In Washington many firms do HVAC work under a general registration, which doesn't say so. Oregon has no general HVAC license, only one for the electrical side of the work.

Texas licenses plumbers through a separate board that isn't on its data portal, and neither Texas nor Oregon licenses roofers.

Connecticut and Delaware also publish license files, but they license people, not firms, so they can't give a list of companies.

How a market is built:

1. **Licenses**: every current license is fetched from the state's portal.
2. **Companies**: licenses are grouped by normalized business name plus county (city in Washington and Oregon). A firm licensed in both trades is one company in two markets, with one page, pipeline card and history. A firm licensed in two states is a separate company in each. Licenses filed under a person's own name are marked as sole proprietors.
3. **State registry**, Texas only (Comptroller franchise taxpayers, dataset `9cir-efmm`): adds address, city, zip, Secretary of State charter date, entity type and sometimes a NAICS code. A registry record is linked only on an exact normalized name (legal suffixes ignored), in the same county. A different county is accepted only for a distinctive name that no other licensed business shares and only one taxpayer has. One registry record links to one company at most. Anything else stays unlinked. Many small shops are assumed names or sole proprietors that never file franchise tax, so most companies have no registry record.
4. **Websites** (paid, about $0.008 each): one search per company. The code fetches up to three candidate homepages and accepts one if it prints the company's own license or phone number, or if it names the company, is about the market's trade and points to its state. It rejects a page that prints another contractor's license (Texas) or another listed company's phone number. Each check's reason is stored and shown. Admins run it in batches from the Market page.

Raw records go into `source_records`, append-only: a new row only when a record's content changes. Each re-import is also compared with the one before, and what changed is written to `company_events`: `market.joined`, `market.left`, `license.transferred`, `license.count_changed` and `license.holders_changed`. The first import reports nothing, because there is nothing to compare it with. `company_sources` records which outside record belongs to which company and why.

```bash
npm run market -- --import tx-hvac                  # free, under a minute; or tx-electrical, wa-hvac, wa-electrical, or-hvac, or-electrical, wa-plumbing, wa-roofing, or-plumbing, all
npm run market -- --websites 50 --market tx-hvac    # one paid search per company, under the daily caps
```

To add a state, describe the market in `lib/market/markets.ts` and write a function that turns its rows into `LicenseRecord`s, as `lib/market/washington.ts` does.

Set `SOCRATA_APP_TOKEN` (free from data.texas.gov) to avoid the portal's anonymous rate limits.

### Sale signals

Most of these firms never publish revenue, so the Market can also be ranked by signs in public records that an owner may be open to a sale. Each company page lists its signals with their points:

| Signal | Points |
| --- | --- |
| In business 15 / 20 / 30 years or more (state charter date, or oldest current license) | 10 / 20 / 30 |
| Holds one of the lowest-numbered 10% / 5% of licenses | 15 / 25 |
| License holder changed in the last year | 20 |
| Every license expired 30 days to a year ago | 15 |
| Named after its license holder | 10 |
| One license holder, counted only beside a long tenure | 10 |
| Fewer licenses than a year ago | 10 |
| Its own pages say it is independently owned | 10 |

25 points is "some" and 45 is "strong". A company gets a caution instead when a run found it already has a corporate owner, it took over another firm's license in the last year, its licenses expired over a year ago, or its name is a church's, school's or public body's. On 24 December 2026, 442 of the 19,710 Texas HVAC companies were strong and 1,834 were some.

A signal doesn't mean a company is for sale. The weights are our judgment. The code never guesses anyone's age.

**How well they work: a little, and mostly age.** We tested them twice.

*Announced sales.* On 25 December 2026 we looked up 31 contractors that buyers announced they had bought between 2022 and 2026 and compared them with the other firms on the same lists. 23% had some or strong signals, against 14% of the others, and a sold firm outscored another firm on its list 56% of the time (95% range 46% to 65%, where 50% is chance). Long time in business, the heaviest signal, was less common among the sold firms. Two things limit this test: most of these deals were made by large buyers, and the records are from after the sale, when a new owner may have changed the license. We kept the weights, because 31 firms are too few to set better ones. `npm run bench:signals` repeats the test, and adding known sales to `benchmark/sold.json` makes it stronger.

*Small firms changing hands.* Washington keeps ended registrations. When one ends and a different person's company registers the same business name with the same phone or in the same city, the business probably changed hands. We found 288 since 2021 and compared each, as it stood that day, with every firm of its kind registered then. The one that changed hands was older 59% of the time (95% range 56% to 62%), and 36% were 15 years or older against 25% of the others. Among the 39 in our trades it was 62% (54% to 70%). This supports counting age, but only as a modest edge. Some of these will be unrelated firms reusing a common name, and it can't judge the signal for firms named after their owner, because buyers often rename those. `npm run bench:handovers` repeats it.

### Weekly updates

Every Monday at 13:00 UTC a worker refreshes the license records of every market you have loaded and stores one update for the team on `/updates`. If the server was off on Monday, it catches up when it starts. If the state's portal is down, the update still goes out and says its records are older. An admin can switch the schedule off on that page.

To send updates out, set `SLACK_WEBHOOK_URL` (one channel for the team) or `SMTP_URL` and `EMAIL_FROM` (people tick "Email me each week" themselves), plus `APP_URL` for links, on both the web server and the worker. **Send a test** checks the setup. Nothing is sent in a week without pipeline changes or new strong signals. Each person gets one copy: a failed delivery is retried for about an hour, only for those it didn't reach.

### HubSpot

Create a private app in HubSpot that can read and write companies and contacts, and set its token as `HUBSPOT_ACCESS_TOKEN` on the web server and the worker. **Send to HubSpot** in the pipeline then adds each company with its contacts and a note holding the figures and their sources. It goes one way and only adds: a company or contact already in HubSpot is linked, never changed, and pressing the button again sends only what's new. It has been tested against a stand-in for HubSpot's API, not a live account.

### Size estimates

Most of these firms publish no figures, so the Market page estimates size where public records allow, always as a range with its method beside it. An estimate is never a fact: it lives in `size_estimates`, never appears as "source states", and a verified reported figure always wins over it.

- **Own PPP loan** (SBA's public loan-level file, data as of 30 September 2024). A 2020–21 loan was 2.5 × average monthly payroll, so payroll ≈ loan × 12 ÷ 2.5. Revenue = payroll ÷ 25–35%, about the payroll share of revenue for both trades (Census, 2022: $80B of $298B for plumbing and HVAC, $69B of $249B for electrical). Reported jobs × $200k–$300k revenue per employee is the cross-check. When the two methods are within 3× of each other, the range spans both. Beyond 3×, the self-reported job count is set aside and flagged. Loans at the $100k-per-employee or self-employed cap are flagged as floors. It describes 2019–20, not today.
- **Linking loans**: exact normalized name in the same county (city in Washington and Oregon), filed under a construction, repair or HVAC-wholesale industry code. A person-named firm or a loan in another county links only when the loan was filed under the firm's own trade (23822x plumbing and HVAC, 23821x electrical) and the name is distinctive. SBA redacts individuals' names, so most one-person shops have no loan on file.
- **Model**, fitted per market, for firms without a loan: log payroll regressed on license count, class A, holders, registry date and age, entity type and website, fitted on four-fifths of the PPP firms and checked on the held-back fifth. It is used only if 70% of held-back estimates land within ±50%. On the first Texas HVAC run it scored 26–29%, no better than guessing the median for everyone (27–29%). These signals do not predict size, so it produces no estimates. Each check is kept in `size_models`.

In the fit score, an estimate in the thesis metric that overlaps the target is its own tier: 6 of 35 size points and **Possible match**, with the reason naming the method and how the run's company was linked (same record, same website, or a distinctive name held by one licensed company). An estimate outside the target earns 0 and leaves the company in Needs checking with that reason. EBITDA theses use an estimate only when `margin_benchmarks` has a sourced row for the industry.

```bash
npm run market -- --ppp      # free: streams SBA's 13 PPP files (about 5.2 GB, 20–25 minutes), keeps loans to these trades and companies, then estimates
npm run market -- --sizes    # free: re-link stored loans and recompute estimates in seconds (also runs after every license import)
```

Loading PPP loans covers the markets loaded at that moment; load them again after adding one. First results, Texas HVAC only (26 November 2026): 11,468,210 loans scanned, 9,735 Texas HVAC loans kept, 2,195 linked to 1,711 companies. That's 9% of the 18,231 business-named firms. 703 of them have an estimate overlapping $2M–10M revenue. In a hand-checked sample of 30 links, three were wrong or doubtful: two common personal names filed under other trades, and a same-name repair shop in another city. The rules above now reject all three.

### Runs from a Market filter

**Check the top 12** on the Market page opens the search form with that filter attached. The run takes the filtered companies in the page's order (up to the run's company cap) instead of searching the web, then checks them like any other run. The filter is stored on the run (`runs.cursor.market`), so Continue takes the next companies from the same list without repeats. Each company keeps its own size estimate, so a revenue thesis puts an overlapping estimate straight into the fit score. Discovery for these runs makes no search or model calls; checking the companies costs the same as in any other run.

## Hosting

The app is ready for a regular Postgres and separate worker processes. It hasn't been deployed yet.

On one machine with Docker, add `POSTGRES_PASSWORD=<letters and digits>` to a `.env` made from `.env.example`, then run `docker compose up --build`. That starts the web server on `127.0.0.1:3000`, a worker and Postgres. Session cookies are HTTPS-only in production, so put an HTTPS proxy in front for anything but localhost. The same image runs either process: the web server by default, the worker with `npm run worker`.

To host the parts separately:

1. **Database**: create a managed Postgres (Neon, Supabase, RDS or similar) and set `DATABASE_URL`. Tables are created on first start.
2. **Web**: `npm run build && npm run start` on any Node 20+ host (Render, Railway, Fly, a VM). Set every variable from `.env.example`, a long random `SESSION_SECRET`, and `NODE_ENV=production` so cookies are marked secure.
3. **Worker**: run `npm run worker` as a second, always-on process with the same variables. With `DATABASE_URL` set, the web server doesn't start a worker of its own. Add more workers only when the model rate limits allow it.
4. **Monitoring**: point an uptime monitor at `/api/health`. It answers 503 when the database is unreachable, or when jobs are waiting and no worker has checked in for 2 minutes. Worker logs are one JSON object per line (`job.start`, `job.done`, `job.retry`, `job.failed`), ready for any log service.
5. **Model limits**: on a paid Groq tier, raise `GROQ_TPM_LIMIT` to your key's tokens-per-minute so prompts carry more page text and companies run 3 at a time. Raise the spend caps to match your budget.

## Reading pages safely

Pages come from strangers, so every request for one goes through `lib/web/guard.ts`. It refuses private and local addresses, checks them while connecting and uses exactly the addresses it checked, so a DNS server can't swap one in afterwards. Each redirect is checked again. `robots.txt` is followed for the bot name `Legolas`. PDFs are parsed in a separate thread with a memory cap and a time limit.

## Data kept over time

Companies are permanent records shared by every run, matched on their own website's domain plus a normalized name. Each one has `first_seen_at` and `last_seen_at`. Every page fetch is stored as its own dated snapshot with a SHA-256 `content_hash` and is never overwritten, so a later re-check can tell what changed. `company_events` holds dated events about a company, for now the changes found in the license records. `digests` keeps every weekly update. `GET /api/companies/<id>` returns everything the company page shows.

## Known limits

- Scanned PDFs, and ones over 15 MB, can't be read; their figures show as "Can't read format". Only the first 60 pages are read.
- Without `BROWSER_PATH`, the fetcher does not run JavaScript, so some sites return little text even after the Tavily fallback. Those companies are flagged "thin evidence".
- On Groq's free tier (8,000 tokens per minute) the model sees roughly 12,000 characters of page text per company, split across its pages, and batches run one company at a time with waits for the rate limit. A Developer-tier key with `GROQ_TPM_LIMIT` raised lets it read up to 12,000 characters per page and run 3 companies at once.
- A site whose `robots.txt` asks bots to stay away is not read, directly or through Tavily. Its companies show thinner evidence.
- Behind an outbound proxy (`NODE_USE_ENV_PROXY=1`), the proxy resolves names, so its own rules decide which addresses pages can come from.
- Many private companies publish no financials, so Needs checking is often the largest group. That is an honest result.
- Currency is USD only when the quote shows "$" on a US page. Other currencies are kept as written and never converted.
- Entity matching is a heuristic. On the company's own domain it accepts quotes that don't name another business.
- Dedupe is conservative and runs within a run. There is no manual merge. Companies without a website identity are not matched across runs.
- Size estimates cover only firms with a linked PPP loan (4,371 companies across the four Texas and Washington markets, 9% of Texas HVAC firms), and describe 2019–20. Without a set of firms whose true revenue is known, the PPP ranges themselves are untested; the median range is about 2.3× wide.
- Size estimates reach a run only when the run's company is a license holder in a loaded market (same record, same website, or a distinctive name). Runs from a US-wide web search rarely are.
- License changes are only as good as the grouping: a business that renames itself or changes county shows up as one company lapsing and another taking over its license.
- Notes, stages, owners and saved views are shared by everyone who can sign in. People can delete only their own notes and views; admins can delete any.
- The sign-in limit is per email, so someone who knows an email can lock it out for 15 minutes at a time.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). New states and trades are the most useful thing to add.

## License

[MIT](LICENSE)
