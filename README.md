# Chief by Bumpwise

**Chief reads your Solana wallet and tells you, in dollars, what your balance can't: what you paid against what it's
worth now, which trading habit is costing you, and why a token moved.**

For anyone who holds tokens on Solana, new to crypto or not. Looking at any wallet needs no account and no signature.
Connect your own (one free sign-in signature that can't move funds) and Chief keeps checking it every 4 hours, and at
once when something in it moves sharply. A beta, built for the CoinGecko API × Superteam "Long Tail" hackathon
(Consumer Apps).

**Live:** https://chief.bumpwise.trade · **Demo video (2 min, Dec 13):** https://youtu.be/YhCCHfM6blU  
*The video linked in the submission form is an earlier cut; this one shows the site as it is now.*  
**No wallet?** [See an example](https://chief.bumpwise.trade/?w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q): a real
wallet holding a spread of well-known Solana tokens, read-only. On Dec 13 it opened with: *"This wallet paid about
$26,153 for what it bought and still holds of 22 tokens, at its average buy prices. That is worth $21,101 now (−19%)."*

## Judges: 2 minutes

No wallet, no sign-in, no key. The examples are real public wallets, so their figures change from day to day.

| Open | What to look for |
|---|---|
| [The default example](https://chief.bumpwise.trade/?w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | The line under the total: the wallet's strongest finding, in dollars. Then tap **Why it moved** on a holding: the cause when Chief found one, and everything it checked. Its trading habits are beside it, in dollars. |
| [A tokenized stock](https://chief.bumpwise.trade/?w=845fgxjLvGpdW3Wj8A6t94NCgvSPhBqpmhujkS62igpv) | What it paid for the stock tokens it bought against what they're worth now, and a card with the issuer, the price against CoinGecko's price for the stock, and whether the US market is open. |
| [The run console](https://chief.bumpwise.trade/?inside=1&w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | Every CoinGecko, Helius and Claude call behind that look, with its status, time and cost (on Dec 13: "70 calls · CoinGecko 20 cr · Helius 3 cr · Claude $0.012"). Turn on **Sources** in the header to trace a number to its call. |
| [Any wallet](https://chief.bumpwise.trade): paste an address | Yours or anyone's, read-only, in about 25 seconds; three a day without signing in. |
| [Chief acting, with sample data](https://chief.bumpwise.trade/?mock=1): tap **See an example wallet** | What Chief does once a wallet is yours, shown on made-up holdings with every signature simulated and nothing sent: tap **Trade** on a holding for a swap that is quoted and checked before you would sign, open **Alerts** for alerts written in plain words beside what Chief read each one as, and open the cards that need the owner. |
| [Set your plan](https://chief.bumpwise.trade/danger/plan?mock=1&plan=running) (optional, real money; this link shows sample data) | Chief carrying out your own rules, written in a form or in your own words, from an account your wallet owns (at most $100 during the beta). The sample shows a running plan: each rule written out exactly as Chief reads it, what it has done, and every trade tied to the rule behind it. Under **Latest**, a buy it skipped says why: "LUMEN's quote was 14% from CoinGecko's price, more than the 10% allowed, so nothing was bought." The real page is [/danger](https://chief.bumpwise.trade/danger). |

**Chief's own check (Dec 12, 2026).** We ran Chief's code on 50 public Solana wallets: the four example wallets of
the time and 46 found through recent trades in CoinGecko pools. 13 traded like bots and 7 were nearly empty, which left
30 ordinary wallets. On 25 of those 30, the rule that now picks a wallet's headline found something to lead with: what
it paid against what it's worth now (7), a costly trading habit (10), one token being most of the wallet (3), a
tokenized stock's own asset moving (2), a holding left out of the total or too big for its market (2), a day's move with
its cause (1). For the other 5, Chief says once that nothing stands out. `test/topFinding.table.test.ts` replays the
rule on those 30 wallets' records.

## Contents

- [Screenshots](#screenshots)
- [What it does](#what-it-does)
- [How the CoinGecko API is used](#how-the-coingecko-api-is-used)
- [How Solana is used](#how-solana-is-used)
- [The Danger Zone](#the-danger-zone) (opt-in, real money, a beta)
- [Run it yourself](#run-it-yourself) (setup, keys, tests)
- [What's new since Dec 1](#whats-new-since-dec-1)
- [Limits](#limits) · [If Chief shuts down](#if-chief-shuts-down) · [Licence](#licence)
- More in `docs/`: [every feature, other services and how it's built](docs/features.md),
  [limits in full](docs/limits.md), [deploying your own copy](docs/deploy.md),
  [HTTPS and browser protections](docs/security-headers.md), [receipts and the run fingerprint](docs/receipts.md),
  [the full shutdown plan](docs/shutdown.md)

## Screenshots

From the live site, signed out, Dec 13, 2026 (wallet addresses blurred).

![The home page: "Know what's happening in your wallet, and why", the buttons to connect on a phone or see an example wallet, the sample wallets by what Chief finds in them, and beside the headline a phone showing the default example as its own page does: its total, today's change, the card "From a real wallet Chief watches" with its finding (it paid about $26,153 for what it still holds of 22 tokens, worth $21,101 now), and its largest holdings](docs/screenshots/2-home.png)

<p>
<img src="docs/screenshots/1-phone-example.png" alt="The default example on a phone: a mixed portfolio, read-only, its total and today's change, then its strongest finding in large type: it paid about $26,153 for what it bought and still holds of 22 tokens, and that is worth $21,101 now; then a card on the tokenized stock it holds while the US market is closed" width="320" />
&nbsp;
<img src="docs/screenshots/4-run-console.png" alt="The run console with ?inside=1: the look's five stages, then each call with its source (Helius, CoinGecko, Bumpwise), endpoint, status, time and age" width="300" />
</p>

![Why a holding moved, on the One big bet example: WEN, up 7.9% over the day. "One wallet bought $2,939 net, 43% of the trading on its main market in 24 hours", "It moved alone: CoinGecko's Cat category moved +0.83%", what this wallet paid on average, and What Chief checked: recent trades, holders, news, its sector and its pool](docs/screenshots/3-why.png)

## What it does

- **The strongest finding first.** Every wallet opens with the one thing worth knowing, usually in dollars, and up to
  two more: what it paid against what it's worth now, a habit that cost money, a holding too big for its market, one
  token being most of the wallet. Code writes these lines, not Claude. When nothing stands out, Chief says so once.
- **Why a holding moved.** For each big mover Chief reads recent trades (was one wallet behind it?), holders, news, the
  token's sector, its pool's liquidity and age, and for a tokenized stock the other companies' tokens for the same
  stock. A line sits under the holding only when it found a cause; **Why it moved** shows everything it checked.
- **Trading habits, with dollar figures.** Once a day, from the last 30 days of trades and the all-time profit and
  loss: holding losers longer than winners, buying back right after a losing sale, adding to tokens that kept falling,
  and more, each beside SOL's own move over the same days. Never advice to buy or sell.
- **It keeps watching.** Your connected wallet (and each example) gets a check every 4 hours, and between checks a
  watcher reads prices every minute and wakes the agent when a holding moves 12% within 15 minutes. What it caught
  shows in a "Chief caught this" strip.
- **Act in your own wallet.** Revoking an old token approval, exiting a position, selling part of a holding, closing
  empty accounts: Chief builds the transaction, simulates and checks it, and you sign it. Nothing leaves your wallet
  without your signature.
- **Every number has its source.** `?inside=1` opens the run console, and the **Sources** switch links each number to
  the call it came from.

The full list, with the cards, the Trade tab, standing orders, memory, receipts, the other services and how it's
built: [docs/features.md](docs/features.md).

## How the CoinGecko API is used

CoinGecko is the agent's main data source. Every page's footer carries "Powered by CoinGecko API" with CoinGecko's
logo. With `?inside=1`, every number on the page links back to the call it came from (turn on the **Sources** switch),
and the run console lists each call under "Data by CoinGecko API".

| Endpoint | What for |
|---|---|
| `/onchain/networks/solana/tokens/multi/{addresses}` | Price, liquidity and top pool of every token the wallet holds |
| `/onchain/simple/networks/solana/token_price/{addresses}` | Price and 24-hour change for the holdings view, and the watcher's minute-by-minute checks (up to 100 tokens a call) |
| WebSocket `stream.coingecko.com/v1` (`OnchainSimpleTokenPrice`) | Live prices while the page is open |
| `/onchain/wallets/{address}/pnl` | What the wallet paid for what it holds: the headline "paid against now" finding, "paid on average" in a holding's answer, standing orders like "tell me if it's down 50% from what I paid", and the all-time win rate in "Your trading" (only tokens bought and then sold, and only when CoinGecko's answer covers every token; otherwise that line is left out) |
| `/onchain/wallets/{address}/pnl` with `sort=unrealized_pnl_usd_desc` | A second page, held tokens first, when the first page (best realized first) was partial and left out a token the wallet still holds: a busy wallet's holdings still get their buy price |
| `/onchain/networks/solana/wallets/{address}/trades` | "Your trading": the wallet's own swaps over the last 30 days (at most 5 pages of 300, once a day), for hold times, sales, buy-backs and adds to falling tokens; the same, read-only, for each example wallet |
| `/coins/markets` | SOL's price and 24-hour change (CoinGecko's main market data for the coin, never an onchain pool's figure), and how the coin behind a wrapped token, or the other companies' tokens for a tokenized stock, moved over a day, a week and a month |
| `/simple/price` | The prices of the other companies' tokens for a tokenized stock |
| `/onchain/networks/solana/tokens/{address}/info` | Safety details (mint and freeze authority, top-10 holders, GeckoTerminal score), categories and holder count |
| `/onchain/networks/solana/pools/multi/{addresses}`, `/pools/{pool}`, `/tokens/{address}/pools` | Pool liquidity, age and price moves, for the exit warning and the why |
| `/onchain/networks/solana/pools/{pool}/trades` | Who traded in the last 24 hours: one wallet behind the move, big sells against big buys |
| `/onchain/networks/solana/tokens/{address}/holders_chart` | Whether holders are arriving or leaving |
| `/onchain/categories/{id}/pools` | Whether the token's whole sector moved |
| `/onchain/networks/solana/pools/{pool}/liquidity_events` | Liquidity pulled from a pool |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Candles Claude may look at when deciding a card |
| `/news`, `/insights` | Recent news and insights about a token |
| `/search` | For a wrapped or bridged token, which coin it tracks (by symbol), to read that coin's news and insights |
| `/rwas/issuers/list`, `/rwas/issuers/{id}`, `/rwas/list`, `/rwas/{id}` | Which holdings are tokenized stocks, ETFs or commodities, who issues them, CoinGecko's price for the asset, and the other companies' tokens for it |

The Danger Zone uses the same client and the same daily budget:

| Endpoint | What for |
|---|---|
| `/onchain/simple/networks/solana/token_price/{addresses}` | `PriceWatch`: one call a minute for the tokens every desk needs, for stop-losses, take-profits and the backstops |
| `/onchain/networks/solana/tokens/multi/{addresses}`, `/tokens/{address}/info`, `/pools/multi/{addresses}` | The buy-side token checks before a copied or planned buy |
| `/onchain/networks/solana/tokens/multi/{addresses}`, `/onchain/simple/.../token_price/{addresses}`, `/tokens/{address}/info`, `/pools/{pool}/ohlcv/hour` | The plan form's market panel: a token's name, logo, price and 7-day chart |

Answers every wallet can share (token details, pools, the tokenized-stock directory) are cached in one Durable Object.
On Dec 13 the default example's look made 70 calls and spent 20 CoinGecko credits; a cached answer costs none.

## How Solana is used

- **Reading the wallet:** every token account (Token and Token-2022, empty ones included) and the SOL balance, through
  Helius RPC.
- **Sign In With Solana,** with a signed-message fallback for wallets without it. Sessions are signed cookies, and
  your wallet's keys never reach the server.
- **Transactions you sign:** built on the server with `@solana/kit` and simulated first. They can:
  - revoke a token approval;
  - exit a position to USDC through Jupiter's route (with its address lookup tables);
  - trade part of a holding against SOL or USDC from the Trade tab. For SOL, the server wraps and unwraps the SOL with
    its own instructions around Jupiter's swap: one transfer of exactly the amount into your own wrapped-SOL account,
    then closed back to you;
  - close empty accounts, or burn dust worth under $1 and then close.

  Each carries a memo receipt (`chief:v1 run=<id> h=<hash>`) tying it to the run that proposed it.
- **Safety checks:** the transaction is checked when it's built and again when you tap, and the signed bytes are
  compared with what was built before anything is sent. The checks allow:
  - only the expected programs;
  - nothing sent to anyone else, and no fees to us;
  - no burn of anything worth $1 or more, or of anything without a price.

  To build a card's transaction the page sends only the card's id; the Trade tab sends the token, the side and the
  amount. Claude never writes an address or an amount: numbers are placeholders that code fills in. It does see token
  addresses when it reads a standing order or a plan rule, so it can name the token you meant.
- **The Danger Zone on chain** (`src/core/squads/`, `programs/swap-guard`):
  - a [Squads](https://github.com/Squads-Protocol/smart-account-program) smart account whose only signer is your
    wallet (threshold 1, no settings authority, no time lock), holding the USDC you put in;
  - two Squads permissions for the account's one trading key (the Chief key for Follow Breakout, a key of its own for
    each plan): buy (USDC into a token, through Jupiter's `shared_accounts_route_v2` only, into a token account the
    account owns, with a daily USDC spending limit) and sell (a token back into the account's own USDC, never capped);
  - the swap guard, a small Rust program, runs before and after every swap through either permission: the swap must be
    a single known Jupiter swap, what it buys must arrive, a buy may not spend more than the per-swap maximum, and
    nothing passes while the stop flag is raised. It is deployed on mainnet at
    `35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ` with its upgrade authority removed, and `scripts/guard-build.sh`
    rebuilds it byte for byte ([its README](programs/swap-guard/README.md));
  - the stop flag: a token account only your wallet can fill; while it holds anything, every swap is refused.

  Your wallet signs setup, withdrawals, stop, limit changes and removing the key. The trading key signs swaps through
  the two permissions, and for a plan, the return of its leftover fee SOL to your wallet (only to your wallet). Not
  audited.

## The Danger Zone

A second product, opt-in, at [/danger](https://chief.bumpwise.trade/danger): **real money, a beta, not audited.** Chief
trades for you, without asking each time, from a separate account your wallet owns: a Squads smart account whose only
owner is your wallet. Two ways to use it:
- **Set your plan:** your own rules (stop-losses, take-profits, dip buys, weekly buys), written in a form or in your
  own words. Open to anyone signed in with a wallet. During the beta a plan holds at most $100 (everything put in
  counts), and at most 25 plan accounts can exist.
- **Follow Breakout:** copy each new trade of Breakout, one of Bumpwise Traders' AI traders. Invite-only for now.
  Signed out, the page shows Breakout's public record on paper and the builder's own real-money follow account, with a
  link to its trades on chain.

Your wallet signs the setup and every withdrawal, stop, limit change and key removal. The trades inside run without a
signature each: the account's trading key holds two narrow permissions (buy and sell through Jupiter), the swap guard
program checks every swap, and the per-swap and daily limits and a stop flag live on chain (details under
[How Solana is used](#how-solana-is-used)). Only your wallet can take money out. Chief charges no fee. Not audited: you
can lose what you put in.

## Run it yourself

You need Node 22.12 or later (`engines` in `package.json`; developed and tested on Node 24). No keys and no Cloudflare
account are needed to try it: `npm run dev` runs the Worker and its Durable Objects locally. Times measured on a
laptop on Dec 12:

```bash
npm install                 # about 10 s
npm test                    # about 14 s: 1,161 unit tests, no network
cp .env.example .dev.vars   # leave it empty to try it; add keys for real data
npm run dev                 # http://localhost:5173
```

Then open http://localhost:5173/?mock=1 and tap **See an example wallet**: a sample wallet with made-up holdings, its
headline findings, a "Chief caught this" strip, its cards and the why, every signature simulated and nothing sent.
http://localhost:5173/danger?mock=1 shows the Danger Zone with a switch for each of its states.

Without `?mock=1` and without keys, no real wallet can be read, and the page says so in one line at the top ("No
CoinGecko or Helius key is set here, so Chief can't read real wallets"), with a link to the sample data.

For real data, each feature needs its key in `.dev.vars` ([.env.example](.env.example) lists them, with no values):
- `COINGECKO_API_KEY` (a paid plan with the onchain wallet, holders, trades and tokenized-stock endpoints): every look
  at a wallet, the why, prices and the watcher.
- `HELIUS_API_KEY`: reading wallets and sending transactions (without it, reading a wallet fails; building and
  sending transactions and the Danger Zone's reads fall back to Solana's public RPC, which is rate-limited).
- `ANTHROPIC_API_KEY`: Claude's wording, card choices and reading plain-word orders and rules (without it, the
  cards and the brief fall back to plain template wording; the headline findings never use Claude).
- `SESSION_SECRET`: signing in.
- The Danger Zone's optional variables (listed in `.env.example`, explained in `src/worker/env.ts`): the deployed swap
  guard's address, the allowlist and trading key for Follow Breakout, Bumpwise's push key, and the plans' settings.

Tests:

```bash
npm test             # 1,161 unit tests, no network (9 more need live keys and are skipped)
npm run test:e2e     # 372 end-to-end tests: the real Worker and agents in workerd, a fake outside world, and Chrome if installed
npx tsc --noEmit     # type check
npm run test:chain   # the Danger Zone on a local copy of mainnet (needs Docker: starts Surfpool, builds the guard)
```

`npm run test:e2e` takes about 11 minutes and can stay silent until the end. Deploying your own copy, and the link
preview card: [docs/deploy.md](docs/deploy.md).

## What's new since Dec 1

This repository's first commit is Dec 2, 2026, and its whole history is here. Built from then: Chief itself, the wallet
side (the agent, the brief, the why, the cards and their transactions, the Trade tab, standing orders, "Your
trading", the watcher, limits and receipts, and the page), and the Danger Zone's app side (setup, the desks, plans
and their rules, the owner's controls, the pages and their routes).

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

## Limits

Chief is free, so the expensive work happens about once a day per person, and its result is saved: opening it again
that day shows the saved result, free and uncounted. Chief's own checks of your wallet every 4 hours are never
counted, and the example wallets are free to open. Everything else (looks at other wallets, Why?, standing orders,
trade quotes, sign-ins, the shared daily budget, the Danger Zone's own allowances and buy rules, and the races known
and accepted) is in [docs/limits.md](docs/limits.md). The numbers live in one table, `src/worker/limits.ts`.

## If Chief shuts down

The money stays in your account: each Danger Zone account is your own Squads smart account and your wallet is its only
signer. What stops is trading, sales included, since the trading keys exist only inside Chief's Worker. With Chief gone
you keep the right to withdraw and to remove the key, but there is no button for them: there is no way yet to withdraw
with Chief completely gone; no page or script for it is built. The full plan, and the order a shutdown would go in:
[docs/shutdown.md](docs/shutdown.md).

## Licence

Everything here is copyright Bumpwise Traders, public to read and to run for evaluation (including by the hackathon's
judges); any other use needs written permission ([LICENSE](LICENSE)). The swap guard in `programs/swap-guard` is under
the Apache License 2.0, and `src/web/qr.ts` keeps its MIT notice from Project Nayuki's QR Code generator.

---

Built by [Bumpwise Traders](https://bumpwise.dev) · Powered by [CoinGecko API](https://www.coingecko.com/en/api) · Data by CoinGecko API
