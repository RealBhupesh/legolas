# Accuracy benchmark

`websites.json` holds 227 real cases: a licensed contractor, a homepage, and whether that homepage is the
contractor's. `npm run bench:accuracy` scores the matching rule on them, and the test suite fails when a
change makes it worse.

## Where the answers come from

Nobody judged these by eye. In December 2026 we took a random sample of companies from the Texas and Washington markets, guessed
`<name>.com` for each, and read the homepages that answered. A case is kept only when a number settles it:

- **Belongs (110):** the page prints the company's own license or phone number, as the state has it.
- **Does not belong, near-identical name (111):** the page belongs to one company by the test above, and the
  case asks about the most similarly named *other* company in the same market.
- **Does not belong, other license (6):** a Texas page that prints a different contractor's license number.

`text` is the opening of the page and the passages around names, places, trade words and numbers, with email addresses
removed. Every excerpt is judged the same as the full page was.

## What it does and doesn't show

- The answers come from numbers, so the score *with* numbers is close to perfect by design. The honest
  measure of the rule is the score on names and places only.
- Five near-identical names still pass here, because the score looks at one company at a time. The app also
  looks up whose phone or license number is on the page. Run once against the full license records
  (24 December 2026), that rejected all five and lost none of the 110 right ones. It can only do so when the
  page's real owner is on record, which is always true of these cases and not always of a real search.
- Guessed addresses favor companies whose site is their name. Search results in real runs are messier.
- It does not cover the figures and ownership facts the AI model reads from pages. The tests check that every
  quote is on the page, but no labelled set of real companies exists for them yet.

## Adding a case

Add an object with the same fields and say in `evidence` what settles it. Don't add a case you can't back with a
number, a filing or the company's own statement.

## Real sales

`sold.json` holds 32 contractors in Texas, Washington and Oregon whose sale was announced, with the source of each.
They come from public deal lists and the buyers' announcements, and each was matched by hand to one licensed firm by
name and place. Deals where two licensed firms could fit, or none did, were left out, as were distributors and
investments that were not a sale. `npm run bench:signals` compares their sale signals with every other firm on the
same lists. One of the 32 matches two records in the current data and is skipped.
