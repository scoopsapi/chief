# What changed, Dec 12 to Dec 15

Moved here from the README's "What's new since Dec 1".

**Dec 15** (live that day), from an outside review of the code and the README:
- Today's change in dollars is the sum of each holding's own change, so a holding with no 24-hour change adds nothing
  to it, and a line under the total says how many holdings worth $1 or more were left out. Before, the day's percent
  was applied to the whole total.
- In sample data, a clean-up gives back only the accounts you picked, its receipt says it was simulated, and no made-up
  signature links to a block explorer.
- The Trade tab shows the token's price and how old that price is, and after a quote, the price that trade gives per
  token. On your own wallet the price is read fresh when the tab opens (the watcher's, else one CoinGecko call); if
  that fails, the last look's price is shown with its age.
- In sample data, every holding answers "Why it moved": made-up numbers, judged by the same rules as a real wallet's.
- A wallet's page shows all three of its findings under the total, and the link that opens the trading habits reads
  "See trading habits".
- A card kept from an earlier look shows the latest look's figures in its sentence, so it agrees with the sale line
  under it (before, the sentence kept the dollars of the look that made the card). A card that can't be filled again
  says how old its figures are on its face, not only under "Why?".
- The README is a short page with three things to try first; everything else, the Danger Zone walkthroughs and the
  builder's real trades on chain included, is in `docs/`.

**Dec 13** (live that day):
- The home page shows the default example inside a phone, as that wallet's own page shows it: its total, today's
  change, its strongest finding and its largest holdings, all from Chief's saved look, nothing made up.
- Set your plan has a section on the home page, below the first screen, and its sample rules show on `/danger` before
  any sign-in. An example wallet says what alerts are and how to set one.
- A new default example: a mixed portfolio that holds its tokens. The Dec 12 default, an active trader, sold nearly
  everything within a day.
- The Danger Zone frames its two accounts apart: "Your own rules" (Set your plan) and "Copy a trader" (Follow
  Breakout), each in its own panel, with both offered side by side before any sign-in.
- A new demo video, recorded on the live site that day.

**Dec 12** (live that day), most of it from Chief's own evaluation of 50 real wallets:
- Every wallet now opens with its strongest real finding, in dollars (`src/core/topFinding.ts`).
- A "why" line sits under a holding only when Chief found a cause. Three new causes: a brand-new pool, a day's trading
  many times the money in the pool, and holders piling in.
- A second profit-and-loss call (held tokens first) gives a busy wallet's holdings their buy price; the all-time win
  rate counts only tokens bought and then sold.
- A "Chief caught this" strip shows the sharp moves the watcher caught, with when and why.
- The home page shows a real finding from a wallet Chief watches, in place of an illustration with made-up numbers.
- New example wallets, each chosen for what Chief finds in it; the Danger Zone left the home page's first screen.
- Fixes: no exit warning on a listed tokenized stock for its issuer's mint and freeze rights; the clean-up card shows
  all the SOL sitting in empty accounts, not one transaction's share; a holding priced by a market with almost no
  money in it is left out of the total; every wallet is checked on one schedule, every 4 hours.

## What's new since Dec 1

This repository's first commit is Dec 2, 2026, and its whole history is here. Built from then: Chief itself, the wallet
side (the agent, the brief, the why, the cards and their transactions, the Trade tab, standing orders, "Your
trading", the watcher, limits and receipts, and the page), and the Danger Zone's app side (setup, the desks, plans
and their rules, the owner's controls, the pages and their routes).

Reused from the author's earlier private project of Nov 2026, "the follow build": a no-money test of following a trader
from a Squads account, run only on a local copy of mainnet and never live.
- **Copied unchanged:** the swap guard, `programs/swap-guard` (only its first comment line and its package description
  differ, as the commit that added it on Dec 3 records); `scripts/guard-build.sh` rebuilds the follow build's program
  byte for byte.
- **Adapted, then changed** (added on Dec 3 and changed since; each file's header, and the commit that added it, says
  what came from where):
  `src/core/follow/rules.ts` (sizing, token rules, the price rule, backstop values), `src/core/follow/desk.ts` (the
  executor's buy and sell checks and the journal), `src/core/follow/tickets.ts` (events into tickets), the Squads
  encoders in `src/core/squads/` (`bytes.ts`, `instructions.ts`, `policy.ts`), and the chain-test helpers in
  `test/chain/support/fork.ts`.

Outside data: Bumpwise Traders is the author's separate project. Chief reads its public file
(`bumpwise.dev/data/site.json`) over HTTPS like any visitor, and, when configured, accepts a signed push of Breakout's
trades whose sender is not in this repository.
