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

**Three things to try:**

| Open | What to look for |
|---|---|
| [The default example](https://chief.bumpwise.trade/?w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | The line under the total: the wallet's strongest finding, in dollars. Then tap **Why it moved** on a holding: the cause when Chief found one, and everything it checked. Its trading habits are beside it, in dollars. |
| [The run console](https://chief.bumpwise.trade/?inside=1&w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | Every CoinGecko, Helius and Claude call behind that look, with its status, time and cost (on Dec 13: "70 calls · CoinGecko 20 cr · Helius 3 cr · Claude $0.012"). Turn on **Sources** in the header to trace a number to its call. |
| [Chief acting, with sample data](https://chief.bumpwise.trade/?mock=1): tap **See an example wallet** | What Chief does once a wallet is yours, shown on made-up holdings with every signature simulated and nothing sent: tap **Trade** on a holding for a swap that is quoted and checked before you would sign, open **Alerts** for alerts written in plain words beside what Chief read each one as, and open the cards that need the owner. |

**More, if you have time:**

| Open | What to look for |
|---|---|
| [Costly trading habits](https://chief.bumpwise.trade/?w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | Open **This wallet's trading habits**: habits such as holding losers longer than winners, buying back after a losing sale or adding to tokens that kept falling, each with its dollar figures and SOL's own move over the same days. On your own wallet most come with an alert you can turn on, such as "Tell me if any single token grows past 30% of my wallet". Examples are read-only. |
| [A tokenized stock](https://chief.bumpwise.trade/?w=845fgxjLvGpdW3Wj8A6t94NCgvSPhBqpmhujkS62igpv) | What it paid for the stock tokens it bought against what they're worth now, and a card with the issuer, the price against CoinGecko's price for the stock, and whether the US market is open. |
| [Any wallet](https://chief.bumpwise.trade): paste an address | Yours or anyone's, read-only, in about 25 seconds; three a day without signing in. |
| [Memory](https://chief.bumpwise.trade/?mock=1&w=MockDemoWa11et11111111111111111111111111111) (sample data) | Tap **Not this one** on a card: the sample asks what Chief should remember (Not now, Too small, Holding long term, Wrong). On a real wallet, code turns the answer into a rule for later cards (Holding long term: no exit or trim cards for that token for 30 days), and **Got it** keeps an information card away until something on it changes. [More](docs/features.md) |
| [Always watching](https://chief.bumpwise.trade/?mock=1&w=MockDemoWa11et11111111111111111111111111111) (sample data) | **Chief caught this**: sharp moves Chief caught, with a cause where it found one (on the sample, "MOSSY +23% in 15 min" names the one wallet that bought; "BONK +9% in 30 min" gives none). On a real connected wallet Chief checks every 4 hours, reads prices every minute, and on a 12% move within 15 minutes looks into it at once (trades, holders, news, sector, pool). **Alerts**, your standing orders in plain words, are checked on every run. |
| [CoinGecko changing a decision](docs/coingecko.md#where-coingeckos-data-changes-a-decision) | A trade from the Trade tab or a card, or a Danger Zone buy, is refused when Jupiter's quote is more than 10% from CoinGecko's price; an exit card needs warning signs read from CoinGecko; a token with no CoinGecko coin page and a near-empty market is left out of the total. The sample plan below shows a buy not made for this reason. |
| [Set your plan](https://chief.bumpwise.trade/danger/plan?mock=1&plan=running) (optional, real money; this link shows sample data) | Chief carrying out your own rules, written in a form or in your own words, from an account your wallet owns (at most $100 during the beta). The sample shows a running plan: each rule written out exactly as Chief reads it, what it has done, and every trade tied to the rule behind it. Under **Latest**, a buy it skipped says why: "LUMEN's quote was 14% from CoinGecko's price, more than the 10% allowed, so nothing was bought." The real page is [/danger](https://chief.bumpwise.trade/danger). [Step by step](docs/set-your-plan.md) |
| [Follow Breakout](https://chief.bumpwise.trade/danger/breakout) (invite-only, real money) | Breakout, an AI trader by Bumpwise Traders, and its public record on paper. Chief copies each new Breakout trade that clears its checks into an account your wallet owns; the builder's own account has done so with real money since Dec 4. [Step by step](docs/follow-breakout.md) |
| [Real trades on chain](docs/real-trades.md) | That account's 9 copied trades, each buy and sale linked on Solscan: each one signed only by the account's trading key and run through Squads, the swap guard and Jupiter. |
| [The swap guard](https://solscan.io/account/35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ) | A small Rust program on mainnet that checks every Danger Zone swap before and after it runs. Its upgrade authority is removed, so it can never change, and `scripts/guard-build.sh` rebuilds it byte for byte. [Its README](programs/swap-guard/README.md) |

**Live, sample, paper or real money:**

| What you see | What it is |
|---|---|
| The example wallets, and any wallet you paste | Real public wallets, read from CoinGecko and Helius; the page says when each look was made |
| Any page with `?mock=1` | Sample data: made-up wallets, tokens and signatures; signing is simulated and nothing is sent |
| Breakout's record | Paper trading: Bumpwise Traders' published trades, with no money behind them |
| A Danger Zone account, and anything you sign | Real money on Solana mainnet, like the builder's own [follow account](docs/real-trades.md) |

**Chief's own check (Dec 12, 2026).** We ran Chief's code on 50 public Solana wallets: the four example wallets of
the time and 46 found through recent trades in CoinGecko pools. 13 traded like bots and 7 were nearly empty, which left
30 ordinary wallets. On 25 of those 30, the rule that now picks a wallet's headline found something to lead with: what
it paid against what it's worth now (7), a costly trading habit (10), one token being most of the wallet (3), a
tokenized stock's own asset moving (2), a holding left out of the total or too big for its market (2), a day's move with
its cause (1). For the other 5, Chief says once that nothing stands out. `test/topFinding.table.test.ts` replays the
rule on those 30 wallets' records.

**An early beta.** On Dec 15 the Danger Zone showed 1 of its 25 plan accounts taken, and the builder's own account had
copied 9 Breakout trades with real money ([on chain](docs/real-trades.md)).

## Contents

- [Screenshots](#screenshots)
- [What it does](#what-it-does) · [How it differs from a dashboard](#how-chief-differs-from-a-wallet-dashboard)
- [Who does what](#who-does-what): Claude, Chief's code, Solana · [How it fits together](#how-it-fits-together)
- [How the CoinGecko API is used](#how-the-coingecko-api-is-used)
- [How Solana is used](#how-solana-is-used)
- [The Danger Zone](#the-danger-zone) (opt-in, real money, a beta)
- [Run it yourself](#run-it-yourself) (setup, keys, tests)
- [What's new since Dec 1](#whats-new-since-dec-1)
- [Limits](#limits) · [If Chief shuts down](#if-chief-shuts-down) · [Licence](#licence)
- More in `docs/`: [every feature, other services and how it's built](docs/features.md),
  [every CoinGecko endpoint](docs/coingecko.md), [Solana in full](docs/solana.md),
  [Set your plan](docs/set-your-plan.md) and [Follow Breakout](docs/follow-breakout.md) step by step,
  [real trades on chain](docs/real-trades.md), [Dec 12 to 15 changes](docs/changelog.md),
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

## How Chief differs from a wallet dashboard

A dashboard shows balances and prices. Chief reads the same wallet and says what they mean: one finding in dollars
first (what you paid against what it's worth now, or the habit that cost money), why a token moved and everything it
checked to find out, and a watch that comes back only when something needs you. Every number can be traced to the
call it came from. Chief builds and checks a transaction, and you sign it; trading without asking is opt-in, inside
limits on chain.

## Who does what

| | Does | Never |
|---|---|---|
| **Claude** (Sonnet 5.5, Haiku 5.5) | Sonnet chooses which of the cards code proposes are worth showing and words them, and writes the "since you last looked" brief and the "Your trading" lines. Haiku reads standing orders and plan rules written in plain words into fixed choices. | Writes a number (code fills in each one), an address or an amount; writes the headline findings; starts a trade |
| **Chief's code** | Every figure and the headline findings, the habits, the cause of a move, the cards it proposes, every check on a quote or transaction, checking and running rules, sizing each Danger Zone trade | Trades on its own outside the Danger Zone |
| **Solana** (Squads, the swap guard) | Only your wallet can withdraw or change the account; the trading key may only swap through Jupiter, USDC into a token and back, inside the account; the daily and per-swap limits on buys; the stop flag | Checks a price: code does that before each swap |

## How it fits together

```mermaid
flowchart LR
  P["Your browser and wallet"] <--> W["Chief: a Cloudflare Worker and Durable Objects<br/>(an agent per wallet, the price watcher, the Danger Zone desks)"]
  W --> CG["CoinGecko API: prices, wallets, pools, news"]
  W --> C["Claude: wording, plain-word rules"]
  W --> H["Helius: Solana reads and sending"]
  W --> J["Jupiter: swap quotes"]
  B["Bumpwise Traders: market read, Breakout's trades"] --> W
  W -- "Danger Zone swaps, by the trading key" --> S["Squads smart account your wallet owns"]
  S -- "checks before and after" --> G["Swap guard"]
  S -- "in between" --> JS["Jupiter swap"]
```

## How the CoinGecko API is used

CoinGecko is the agent's main data source. Every page's footer carries "Powered by CoinGecko API" with CoinGecko's
logo. With `?inside=1`, every number on the page links back to the call it came from (turn on the **Sources** switch),
and the run console lists each call under "Data by CoinGecko API".

Onchain: token and pool details, simple token prices and the live WebSocket stream, the wallet's profit and loss and
its trades, pool trades, holders over time, categories' pools, liquidity events and candles. Also `/coins/markets`,
`/simple/price`, `/news`, `/insights`, `/search` and the tokenized-asset (`/rwas`) endpoints. Each endpoint and what
it is for, the Danger Zone's included: [docs/coingecko.md](docs/coingecko.md).

Where its data changes what Chief does ([in full](docs/coingecko.md#where-coingeckos-data-changes-a-decision)):

| CoinGecko's figure | What Chief does with it |
|---|---|
| Its price, against Jupiter's quote | Refuses a trade from the Trade tab or a card, or a Danger Zone buy, when more than 10% apart |
| Pool money, authorities, trust score, top-10 holders | Offers an exit card only on two or more warning signs |
| No coin page, and pools far smaller than the holding | Leaves the holding out of the total |
| The asset's price and its other tokens | Tells a tokenized stock's own move from its token's thin market |
| A token's liquidity, age and holders | Refuses a plan's buy of a token whose market is too thin or too new |

Answers every wallet can share (token details, pools, the tokenized-stock directory) are cached in one Durable Object.
On Dec 13 the default example's look made 70 calls and spent 20 CoinGecko credits; a cached answer costs none.

## How Solana is used

- **Reading the wallet** through Helius RPC; **Sign In With Solana** to connect, and your wallet's keys never reach
  the server.
- **Transactions you sign:** revoke a token approval, exit to USDC, trade from the Trade tab, close empty accounts.
  Each is built on the server with `@solana/kit`, simulated, checked when it's built and again when you tap (only the
  expected programs, nothing sent to anyone else, no fees to us), and the signed bytes are compared with what was
  built before anything is sent. Each carries a memo receipt tying it to the run that proposed it.
- **The Danger Zone on chain:** a Squads smart account your wallet alone controls, two narrow permissions for its
  trading key, the swap guard and a stop flag. In full: [docs/solana.md](docs/solana.md).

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

Step by step: [Set your plan](docs/set-your-plan.md) · [Follow Breakout](docs/follow-breakout.md) · [Real trades](docs/real-trades.md).

## Run it yourself

You need Node 22.12 or later (`engines` in `package.json`; developed and tested on Node 24). No keys and no Cloudflare
account are needed to try it: `npm run dev` runs the Worker and its Durable Objects locally. Times measured on a
laptop on Dec 12:

```bash
npm install                 # about 10 s
npm test                    # about 14 s: 1,204 unit tests, no network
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
npm test             # 1,204 unit tests, no network (9 more need live keys and are skipped)
npm run test:e2e     # 388 end-to-end tests: the real Worker and agents in workerd, a fake outside world, and Chrome if installed
npx tsc --noEmit     # type check
npm run test:chain   # the Danger Zone on a local copy of mainnet (needs Docker: starts Surfpool, builds the guard)
```

The browser tests use the Chrome installed on the machine, and are skipped when there is none. To use Playwright's own
Chromium instead (`--maxWorkers=2` runs fewer test files at once, for a smaller machine; `E2E_HEADED=1` shows the
browser):

```bash
npx playwright-core install chromium
E2E_BROWSER=chromium npm run test:e2e -- --maxWorkers=2
```

`npm run test:e2e` takes about 11 minutes and can stay silent until the end. Deploying your own copy, and the link
preview card: [docs/deploy.md](docs/deploy.md).

## What's new since Dec 1

This repository's first commit is Dec 2, 2026, and its whole history is here. Built from then: Chief itself, the wallet
side (the agent, the brief, the why, the cards and their transactions, the Trade tab, standing orders, "Your
trading", the watcher, limits and receipts, and the page), and the Danger Zone's app side (setup, the desks, plans
and their rules, the owner's controls, the pages and their routes).

What changed on Dec 12, 13 and 15, day by day: [docs/changelog.md](docs/changelog.md).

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
