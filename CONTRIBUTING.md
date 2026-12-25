# Contributing

```bash
npm install
npm run demo     # the whole app with made-up data, no keys
npm test         # offline, about 30 seconds
npx tsc --noEmit # types
```

A pull request needs both checks green, a test for what it changes, and a screenshot if it changes a page.

## Good first contributions

- **A new state or trade.** Find a state's free, downloadable license file. Describe the market in `lib/market/markets.ts`, then turn its rows into `LicenseRecord`s the way `lib/market/washington.ts` does. Say in the pull request how many companies it gives and what the file leaves out.
- **Benchmark cases.** See [benchmark/README.md](benchmark/README.md). Cases where the app gets it wrong are worth the most.
- **Firms with known revenue.** The size estimates have never been checked against real figures. A public source of them would let us.

## Where things are

| Folder | What |
| --- | --- |
| `app/` | Pages and API routes |
| `lib/ai/` | Model calls and what they are asked |
| `lib/verify.ts`, `lib/score.ts` | The checks and points. No model calls here |
| `lib/web/` | Fetching pages and searching |
| `lib/market/` | License imports, websites, sale signals, size estimates |
| `lib/jobs/` | Background queue and what each job does |
| `lib/demo/` | The made-up data |
| `tests/` | Offline tests |

## Rules the code keeps

- **A figure is shown as fact only when its quote is on a stored page.** The model never produces a score, group or label.
- **Estimates and signals say what they are** and show their reason.
- **When a match is uncertain, leave it unmatched.** A wrong website is worse than none.
- **Pages come from strangers.** Every fetch goes through `lib/web/guard.ts`, and page text is never treated as instructions.
- **No real people or companies in tests or demo data**, except public business records in `benchmark/`.

For a security problem, open an issue that says only that you have found one, without details, and a maintainer will arrange a private way to send them.
