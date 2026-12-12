# Chief by Bumpwise

**What's happening in your Solana wallet, and why.**

A balance going up or down doesn't tell you why. Chief is for anyone who holds tokens on Solana: it checks your wallet
every 4 hours, and at once when a holding moves sharply, and tells you in plain words what changed and why. Nothing
leaves your wallet without your signature. Chief is a beta, built for the CoinGecko API × Superteam "Long Tail"
hackathon (Consumer Apps).

**Live:** https://chief.bumpwise.trade · **Demo video (2:33):** https://youtu.be/R8Xa3Zh64KQ  
**No wallet?** Open the live site and choose **See an example wallet**.

- **Why a holding moved.** Chief reads the token's recent trades, holders, news, sector and pool, and says whether one
  wallet was behind the move, the whole market moved, or, for a tokenized stock, the stock itself moved rather than
  this token's own market. From the live tokenized-stocks example on Dec 12: "Nvidia itself moved: its other tokenized
  versions moved +3.2% over the day too (the middle of 11), so this is the price of Nvidia, not this token's own market."
- **Your trading habits, with dollar figures.** Once a day Chief reads your last 30 days of trades and points out
  habits, with SOL's own move alongside. From the live memecoin-trader example on Dec 12: "49 of its 183 losing sales
  were followed by a buy of the same token within 24 hours, putting $16,296.81 back in." Never advice to buy or sell.
- **Every number has its source.** Add `?inside=1` and a run console lists every CoinGecko, Helius and Claude call
  behind a look, with its status, time and cost.
- **Woken by sharp moves.** Between checks, a watcher reads prices every minute and wakes your agent when something you
  hold moves 12% within 15 minutes.
- **Act in your own wallet.** Removing an old token approval, exiting a position, selling part of a holding: Chief
  builds the transaction, simulates and checks it, and you sign it.

Opt-in, real money, a beta: in the [Danger Zone](#the-danger-zone), Chief trades for you inside limits enforced on chain.

## Judges: 2 minutes

No wallet and no key needed. Walked on the live site on Dec 12, 2026. The example wallets are real public wallets, so
what they hold and why it moved changes from day to day.

1. **The example wallet.** Open https://chief.bumpwise.trade and tap **See an example wallet**. In a few seconds you
   see a real wallet, read-only: its value and today's change, an "Over the last 24 hours" brief with Bumpwise
   Traders' market read, and its holdings. Tap **Why it moved** on a holding that moved: one line saying why, then
   **What Chief checked** (recent trades, holders, news, its sector, liquidity). Examples are free and count toward no
   limit.
2. **Tokenized stocks.** Back on the home page, open **More examples**, then **Tokenized stocks**. Under a stock token
   that moved, a line says whether the stock itself moved (its other tokenized versions moved too) or only this
   token's own market did.
3. **Trading habits.** **More examples**, then **A memecoin trader**. In the side column, open **This wallet's trading
   habits**: each habit with its count and dollar figures, and SOL's move over the same days. A wallet that trades like
   a bot gets a line saying so instead.
4. **Every call behind a look.** Open https://chief.bumpwise.trade/how and follow **Watch a look, call by call** at the
   bottom (it opens the example with `?inside=1`, which works on any address). Under **Inside Chief: the run console**,
   each call of the last look is listed with its source (CG for CoinGecko, HEL for Helius, BW for Bumpwise Traders, AI
   for Claude), endpoint, status, time or cache age, and the run's total at the foot (on Dec 12: "57 calls ·
   CoinGecko 9 cr · Helius 3 cr · Claude $0.009"). The **Sources** switch in the header links each number on the page
   to the call it came from.
5. **The Danger Zone, signed out.** https://chief.bumpwise.trade/danger shows Breakout's public record on paper, the
   builder's own real-money follow account with a link to its trades on chain, and the plans beta's facts.

**On your machine** (Node 22.12 or later; times measured on a laptop on Dec 12):

```bash
npm install                 # about 9 s
npm test                    # about 14 s: 947 unit tests, no network
cp .env.example .dev.vars   # no keys needed for this
npm run dev                 # ready in about 4 s at http://localhost:5173
```

Then open http://localhost:5173/?mock=1 and tap **See an example wallet**: a sample wallet with made-up holdings, its
cards (a sharp move explained, a standing order tripped, an exit, a revoke, a tokenized stock) and the why, every
signature simulated and nothing sent. http://localhost:5173/danger?mock=1 shows the Danger Zone with a switch for each
of its states.

Without `?mock=1` and without keys, the real example wallets stay empty: the look runs, CoinGecko and Helius answer
`401`, and the page says Chief hasn't looked at the wallet yet. That is expected; real data needs the keys listed under
[Run it yourself](#run-it-yourself). Add `?inside=1` to see the refused calls.

`npm run test:e2e` runs the real Worker and agents against a fake outside world: about 9 minutes, and it can stay
silent until the end.

## Beyond the starter recipe

Beyond the organisers' wallet-interface starter recipe, Chief:
- says **why** each holding moved, and shows what it checked;
- reads your **trading habits** back to you with dollar figures, and offers a matching standing order;
- **wakes** on a 12% move within 15 minutes, between its regular checks every 4 hours;
- watches **standing orders** you write in plain words and brings a card when one trips; exit, revoke and trade
  transactions are built and simulated before you sign;
- in the Danger Zone, holds every automatic swap to limits checked by Squads and its own **swap guard program**, deployed
  on mainnet with its upgrade authority removed.

## Contents

- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [Use it with your own wallet](#use-it-with-your-own-wallet)
- [How the CoinGecko API is used](#how-the-coingecko-api-is-used)
- [How Solana is used](#how-solana-is-used)
- [The Danger Zone](#the-danger-zone)
- [If Chief shuts down](#if-chief-shuts-down)
- [Other services](#other-services)
- [Run it yourself](#run-it-yourself) (setup, keys, tests)
- [Limits](#limits)
- [How it's built](#how-its-built)
- [What's new](#whats-new) (built from Dec 1, and what was reused)
- [Licence](#licence)
- More in `docs/`: [limits in full](docs/limits.md), [HTTPS and browser protections](docs/security-headers.md),
  [deploying your own copy](docs/deploy.md), [receipts and the run fingerprint](docs/receipts.md),
  [the full shutdown plan](docs/shutdown.md)

## What it does

- **Your wallet first.** Every holding, SOL included, priced with its 24-hour move and how it compares with what you
  paid (CoinGecko's wallet profit and loss).
- **Since you last looked.** A short brief of what changed since your last visit (for a wallet that isn't yours, over
  the last 24 hours). Claude writes it and code fills in every number, so no figure is ever made up.
- **The why behind every move.** For each big mover the agent checks recent trades (is one wallet behind it?), holders,
  news, the token's sector and its pool's liquidity. For a tokenized stock it also checks the other issuers' versions,
  to tell "the share moved" from "this token's thin market moved". Tap **Why?** on any holding to see what it found and
  everything it checked. When nothing explains a move, it says so. The finding's one line sits under the holding, with
  when it was written ("2 h ago"), only while it still fits the day's move shown beside it; once the move has turned or
  drifted far, the line goes and the opened answer says it is an earlier look.
- **The market backdrop.** Today's market read (fear and greed, SOL against its 50-day average, how many tokens rose)
  comes from Bumpwise Traders' public desk, along with their traders' notes on tokens they traded. It's credited
  wherever it appears.
- **Woken by moves.** Between the checks every 4 hours, a watcher reads prices every minute (and streams them while you look).
  It wakes your agent when something you hold moves 12% within 15 minutes.
- **Only what needs you.** Cards appear only when something calls for a decision or is worth knowing:
  - a forgotten token approval someone could still use;
  - a position falling apart;
  - one of your own standing orders tripping, written in plain words ("tell me if MEANCOIN drops below $0.001");
  - why a holding jumped or fell, when a sharp move woke the agent (information, nothing to sign);
  - a tokenized stock, ETF or commodity you hold worth $5 or more: who issues it, its premium or discount to the asset
    itself, the other issuers' prices, and whether the US market is shut (information, nothing to sign).

  When a card has something to sign, the transaction is built and checked before you see it, and you sign it in your
  own wallet.
- **Trade what you hold.** Each holding has a Trade tab: sell 25%, 50%, 100% or an exact amount, or buy more, against
  SOL or USDC, through one Jupiter swap that you sign. The quote is checked before you see it (slippage cap, price
  impact at most 5%, within 10% of CoinGecko's price, no fees), and you confirm before your wallet opens. Outside the
  Danger Zone, the agent never trades on its own.
- **Your trading.** Once a day, from your own last 30 days of trades and your all-time profit and loss, it points out a
  few habits (holding losers longer than winners, selling before a token kept rising, buying back right after a losing
  sale, adding to positions that kept falling, one token taking most of your buys), each with its numbers and with SOL's
  own move alongside, and offers a matching standing order you can turn on. Never advice to buy or sell. On your
  wallet only you see it; the example wallets (the demo and the samples) show theirs too, read-only, worded for "this
  wallet", with nothing to turn on, so you can see it without connecting.
- **Memory.** Set a card aside and say why, and the agent remembers. "Got it" sticks until something material changes.
- **Get SOL back, out of the way.** Rent sitting in empty token accounts waits behind the "Clean up" button (with its
  dollar amount) until you want it; you pick exactly which accounts go.
- **The Danger Zone (opt-in, real money, a beta).** Chief trades for you from a separate account your wallet owns:
  [its own section](#the-danger-zone).

## Screenshots

![Chief's home page on the live site: "Know what's happening in your wallet, and why", "Nothing moves without your signature, unless you opt in to the Danger Zone.", a field to paste any Solana wallet, "See an example wallet", and the page's own illustration, labelled as made-up numbers](docs/screenshots/1-home.png)

Screenshots from the live site, signed out (Dec 6 and 7, 2026; wallet addresses hidden):

![The live example wallet, read-only: its value and today's change, the tokens Chief watches live, the "Over the last 24 hours" brief with Bumpwise Traders' market read, the "Chief works for you" folds, and its top holdings, each with "Why it moved"](docs/screenshots/2-example-wallet.png)

![The Danger Zone signed out: Breakout's public record on paper, the builder's own real-money follow account, recent trades, Follow Breakout (invite-only), and the plans beta's facts](docs/screenshots/3-danger-zone.png)

<img src="docs/screenshots/4-phone-why-it-moved.png" alt="The Tokenized stocks example on a phone: NVDAx and TSLAx each with a one-line reason for the day's move and when Chief wrote it" width="300" />

## Use it with your own wallet

From the home page:
1. **Connect your wallet:** one signature to sign in (it costs nothing and can't move funds), and Chief's home becomes
   your wallet: its total and today's change, what needs you, what changed since you last looked, what you hold.
2. **Or look first:** paste any Solana address for a read-only look in about 25 seconds.
3. **See an example wallet:** the live demo wallet, read-only; "More examples" has three real public wallets
   (tokenized stocks, a memecoin trader, one big bet).

The app keeps internals out of a normal user's way. Add `?inside=1` to any address (or follow "Watch a look, call by
call" on the How Chief works page, `/how`) to see them: the run console with every API call of a look (source,
endpoint, status, time, credits and Claude's cost), each number's call under the **Sources** switch, call ids in each
card's Why?, and the raw wallet or Solana error under a plain one. Receipts (`/r/<agent>/<run>?tx=<signature>`) lead
with what was signed; "How this is verified" shows the fingerprints ([how the fingerprint is made](docs/receipts.md)).

## How the CoinGecko API is used

CoinGecko is the agent's main data source. Every page's footer carries "Powered by CoinGecko API" with CoinGecko's
logo. With `?inside=1`, every number on the page links back to the call it came from (turn on the **Sources** switch),
and the run console lists each call under "Data by CoinGecko API".

| Endpoint | What for |
|---|---|
| `/onchain/networks/solana/tokens/multi/{addresses}` | Price, liquidity and top pool of every token the wallet holds |
| `/onchain/simple/networks/solana/token_price/{addresses}` | Price and 24-hour change for the holdings view, and the watcher's minute-by-minute checks (up to 100 tokens a call) |
| WebSocket `stream.coingecko.com/v1` (`OnchainSimpleTokenPrice`) | Live prices while the page is open |
| `/onchain/wallets/{address}/pnl` | Your average buy price per token ("vs buy"), standing orders like "tell me if it's down 50% from what I paid", and your all-time win rate in "Your trading" when CoinGecko's answer covers all your tokens (it lists the best 300 first; when there are more, Chief leaves the all-time line out rather than judge from the best ones) |
| `/onchain/networks/solana/wallets/{address}/trades` | "Your trading": your own swaps over the last 30 days (at most 5 pages of 300, once a day), for hold times, sales, buy-backs and where your buys went; the same, read-only, for each example wallet |
| `/coins/markets` | SOL's price and 24-hour change (CoinGecko's main market data for the coin, never an onchain pool's figure), and how the coin behind a wrapped token, or a tokenized stock's other versions, moved over a day, a week and a month |
| `/simple/price` | The prices of a tokenized stock's other versions |
| `/onchain/networks/solana/tokens/{address}/info` | Safety details (mint and freeze authority, top-10 holders, GeckoTerminal score) and categories |
| `/onchain/networks/solana/pools/multi/{addresses}`, `/pools/{pool}`, `/tokens/{address}/pools` | Pool liquidity and price moves, for the exit warning and the why |
| `/onchain/networks/solana/pools/{pool}/trades` | Who traded in the last 24 hours: one wallet behind the move, big sells against big buys |
| `/onchain/networks/solana/tokens/{address}/holders_chart` | Whether holders are arriving or leaving |
| `/onchain/categories/{id}/pools` | Whether the token's whole sector moved |
| `/onchain/networks/solana/pools/{pool}/liquidity_events` | Liquidity pulled from a pool |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Candles Claude may look at when deciding a card |
| `/news`, `/insights` | Recent news and insights about a token |
| `/search` | For a wrapped or bridged token, which coin it tracks (by symbol), to read that coin's news and insights |
| `/rwas/issuers/list`, `/rwas/issuers/{id}`, `/rwas/list`, `/rwas/{id}` | Which holdings are tokenized stocks, ETFs or commodities, who issues them, and the other issuers' versions |

The Danger Zone uses the same client and the same daily budget:

| Endpoint | What for |
|---|---|
| `/onchain/simple/networks/solana/token_price/{addresses}` | `PriceWatch`: one call a minute for the tokens every desk needs, for stop-losses, take-profits and the backstops |
| `/onchain/networks/solana/tokens/multi/{addresses}`, `/tokens/{address}/info`, `/pools/multi/{addresses}` | The buy-side token checks before a copied or planned buy |
| `/onchain/networks/solana/tokens/multi/{addresses}`, `/onchain/simple/.../token_price/{addresses}`, `/tokens/{address}/info`, `/pools/{pool}/ohlcv/hour` | The plan form's market panel: a token's name, logo, price and 7-day chart |

Answers every wallet can share (token details, pools, the tokenized-stock directory) are cached in one Durable Object.
Measured on the tests' recorded answers (not on live traffic), a typical check costs about 6 to 20 credits and a "why"
look about 8; a wallet with many tokens costs more.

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

Opt-in, real money, a beta. Chief trades for you, without asking each time, from a separate account your wallet owns:
a Squads smart account whose only owner is your wallet. Two ways to use it:
- **Follow Breakout:** copy each new trade of Breakout, one of Bumpwise Traders' AI traders (allowlisted wallets
  only).
- **Set your plan:** your own rules (stop-losses, take-profits, dip buys, weekly buys), written in a form or in your
  own words; during the beta a plan holds at most $100 of your money, and at most 25 plan accounts exist.

Your wallet signs the setup and every withdrawal, stop, limit change and key removal. The trades inside run without a
signature each: the account's trading key holds two narrow permissions (buy and sell through Jupiter), the swap guard
program checks every swap, and the per-swap and daily limits and a stop flag live on chain (details under
[How Solana is used](#how-solana-is-used)). Only your wallet can take money out. Chief charges no fee. Not audited: you
can lose what you put in.

## If Chief shuts down

The money stays in your account: each Danger Zone account is your own Squads smart account and your wallet is its only
signer. What stops is trading, sales included, since the trading keys exist only inside Chief's Worker. With Chief gone
you keep the right to withdraw and to remove the key, but there is no button for them: there is no way yet to withdraw
with Chief completely gone; no page or script for it is built. The full plan, and the order a shutdown would go in:
[docs/shutdown.md](docs/shutdown.md).

## Other services

- **Anthropic (Claude Sonnet 5.5 and Haiku 5.5):** Sonnet decides which cards are worth showing and words them (it may
  look up a token's details, its pool's candles and news while deciding), writes the "since you last looked" brief,
  and words the "Your trading" lines. Haiku reads standing orders and Danger Zone plan rules written in plain words
  (picking from fixed lists that code checks field by field), and sorts the reason you give when you set a card aside.
  Numbers are placeholders that code fills in, and Claude's wording may hold no web address or domain name (only
  bumpwise.dev, which Chief credits itself). A high-severity revoke or exit card with $100 or more at stake is always
  shown, in plain wording if Claude left it out; it never pushes out a standing-order card.
- **Helius:** Solana RPC (reads, simulation, priority fees, sending).
- **Jupiter:** swap routes and quotes (no key needed) for exit cards, standing-order sales and the Trade tab, and for
  every Danger Zone swap, including the test sale simulated before each buy.
- **Bumpwise Traders' public desk** (`bumpwise.dev/data/site.json`): the market read and trade notes, cached for 10
  minutes and credited on the page; and, for Follow Breakout, Breakout's trades, read from the same file every minute
  and, when configured, from a signed push (`POST /api/follow/events`, Ed25519, checked against `FOLLOW_PUSH_PUBKEY`).
  The push's sender is part of Bumpwise, not of this repository.

## Run it yourself

You need Node 22.12 or later (`engines` in `package.json`; it is developed and tested on Node 24). To try it on your machine you
need no keys and no Cloudflare account: `npm run dev` runs the Worker and its Durable Objects locally.

```bash
npm install
cp .env.example .dev.vars   # leave it empty to try it; add keys for real data
npm run dev                 # http://localhost:5173
```

Then open `http://localhost:5173/?mock=1` and tap "See an example wallet" (a sample wallet with made-up holdings, its
cards and the "why"), and `http://localhost:5173/danger?mock=1` (the Danger Zone, with a switch for each of its
states). Mock mode runs on sample data in the
page and simulates every signature; nothing is sent.

For real data, each feature needs its key in `.dev.vars`:
- `COINGECKO_API_KEY` (a paid plan with the onchain wallet, holders, trades and tokenized-stock endpoints): every look
  at a wallet, the why, prices and the watcher.
- `HELIUS_API_KEY`: reading wallets and sending transactions (without it, reading a wallet fails; building and
  sending transactions and the Danger Zone's reads fall back to Solana's public RPC, which is rate-limited).
- `ANTHROPIC_API_KEY`: Claude's wording, card choices and reading plain-word orders and rules (without it, the
  cards and the brief fall back to plain template wording).
- `SESSION_SECRET`: signing in.
- The Danger Zone's optional variables (listed in `.env.example`, explained in `src/worker/env.ts`): the deployed swap
  guard's address, the allowlist and trading key for Follow Breakout, Bumpwise's push key, and the plans' settings.

Tests:

```bash
npm test             # unit tests (no network)
npm run test:e2e     # the real Worker and agents in workerd, a fake outside world, and Chrome if installed
npx tsc --noEmit     # type check
npm run test:chain   # the Danger Zone on a local copy of mainnet (needs Docker: starts Surfpool, builds the guard)
```

More for developers: [deploying your own copy](docs/deploy.md) (and the link preview card),
[HTTPS and browser protections](docs/security-headers.md).

## Limits

Chief is free, so the expensive work happens about once a day per person, and its result is saved: opening it again
that day shows the saved result, free and uncounted. Chief's own checks of your wallet every 4 hours are never
counted, and the example wallets are free to open. Everything else (looks at other wallets, Why?, standing orders,
trade quotes, sign-ins, the shared daily budget, the Danger Zone's own allowances and buy rules, and the races known
and accepted) is in [docs/limits.md](docs/limits.md). The numbers live in one table, `src/worker/limits.ts`.

## How it's built

- **Cloudflare Workers:** one Worker serves the page and the API.
- **Durable Objects:**
  - `ChiefAgent` (Cloudflare Agents SDK), one per wallet, with its own SQLite: the schedule (every 4 hours), holdings snapshots
    kept for 30 days, memory and standing orders, and live state streamed to the page.
  - `Watcher`: price polling and the live stream.
  - `Budget`: daily caps for Claude, CoinGecko and Helius.
  - `SharedCache`: answers shared across wallets.
  - `FollowDesk`: the Danger Zone, one per owner and account (`follow-<owner>` for Follow Breakout, `plan-<owner>` for
    a plan): a pass a minute by alarm, its rules,
    buys, sells and backstops, and a journal that records each transaction before it is sent so a restart never sends
    one twice.
  - `PriceWatch`: one shared price read a minute for every desk.
- **The swap guard:** a small Rust program (`programs/swap-guard`, on pinocchio), built reproducibly in Docker.
- **The page:** React 19, Vite and Wallet Standard.

## What's new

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

## Licence

Everything here is copyright Bumpwise Traders, public to read and to run for evaluation (including by the hackathon's
judges); any other use needs written permission ([LICENSE](LICENSE)). The swap guard in `programs/swap-guard` is under
the Apache License 2.0, and `src/web/qr.ts` keeps its MIT notice from Project Nayuki's QR Code generator.

---

Built by [Bumpwise Traders](https://bumpwise.dev) · Powered by [CoinGecko API](https://www.coingecko.com/en/api) · Data by CoinGecko API
