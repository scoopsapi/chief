# How Chief works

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
built: [docs/features.md](features.md).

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
[How Solana is used](solana.md)). Only your wallet can take money out. Chief charges no fee. Not audited: you
can lose what you put in.

Step by step: [Set your plan](set-your-plan.md) · [Follow Breakout](follow-breakout.md) · [Real trades](real-trades.md).
