# Chief by Bumpwise

**What's happening in your Solana wallet, and why.**

Your own AI agent checks your holdings every 4 hours, and right away when one moves sharply. When you open it, it tells you what changed since you last looked,
and why: one wallet dumped the token, the whole market sold off, or the tokenized stock moved because the share itself
did. Nothing leaves your wallet without your signature; in the opt-in Danger Zone you sign once to set up a separate
account and Chief trades inside limits the blockchain enforces.

Live: **https://chief.bumpwise.trade** · Built for the CoinGecko API × Superteam "Long Tail" hackathon (Consumer Apps).

Demo video (2:33): **https://youtu.be/R8Xa3Zh64KQ**

![Chief's home page on the live site: "Know what's happening in your wallet, and why", "Nothing moves without your signature, unless you opt in to the Danger Zone.", a field to paste any Solana wallet, "See an example wallet", and the page's own illustration, labelled as made-up numbers](docs/screenshots/1-home.png)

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
- **The Danger Zone (opt-in, real money, a beta).** Chief trades for you, without asking each time, from a separate
  account your wallet owns: a Squads smart account whose only owner is your wallet. Two ways to use it:
  - **Follow Breakout:** copy each new trade of Breakout, one of Bumpwise Traders' AI traders (allowlisted wallets
    only).
  - **Set your plan:** your own rules (stop-losses, take-profits, dip buys, weekly buys), written in a form or in your
    own words; during the beta a plan holds at most $100 of your money, and at most 25 plan accounts exist.

  Your wallet signs the setup and every withdrawal, stop, limit change and key removal. The trades inside run without a
  signature each: the account's trading key holds two narrow permissions (buy and sell through Jupiter), the swap guard program
  checks every swap, and the per-swap and daily limits and a stop flag live on chain. Only your wallet can take money
  out. Chief charges no fee. Not audited: you can lose what you put in.

Screenshots from the live site, signed out (Dec 6 and 7, 2026; wallet addresses hidden):

![The live example wallet, read-only: its value and today's change, the tokens Chief watches live, the "Over the last 24 hours" brief with Bumpwise Traders' market read, the "Chief works for you" folds, and its top holdings, each with "Why it moved"](docs/screenshots/2-example-wallet.png)

![The Danger Zone signed out: Breakout's public record on paper, the builder's own real-money follow account, recent trades, Follow Breakout (invite-only), and the plans beta's facts](docs/screenshots/3-danger-zone.png)

<img src="docs/screenshots/4-phone-why-it-moved.png" alt="The Tokenized stocks example on a phone: NVDAx and TSLAx each with a one-line reason for the day's move and when Chief wrote it" width="300" />

## Try it in a minute

From the home page:
1. **Connect your wallet:** one signature to sign in (it costs nothing and can't move funds), and Chief's home becomes
   your wallet: its total and today's change, what needs you, what changed since you last looked, what you hold.
2. **Or look first:** paste any Solana address for a read-only look in about 25 seconds.
3. **See an example wallet:** the live demo wallet, read-only; "More examples" has three real public wallets
   (tokenized stocks, a memecoin trader, one big bet).

### Chief's internals, for judges

The app keeps internals out of a normal user's way. Add `?inside=1` to any address (or follow "Watch a look, call by
call" on the How Chief works page, `/how`) to see them: the run console with every API call of a look (source,
endpoint, status, time, credits and Claude's cost), each number's call under "Show the sources", call ids in each
card's Why?, and the raw wallet or Solana error under a plain one. Receipts (`/r/<agent>/<run>?tx=<signature>`) lead
with what was signed; "How this is verified" shows the fingerprints. The fingerprint is sha256 of
`JSON.stringify({ id, wallet, startedAt, calls: calls.map(c => [c.id, c.path, c.status, c.at]), blocks, cardIds, headline })`,
and the signed transaction's memo carries `chief:v1 run=<run id> h=<first 16 hex>`.

## How the CoinGecko API is used

CoinGecko is the agent's main data source. Every page's footer carries "Powered by CoinGecko API" with CoinGecko's
logo. With `?inside=1`, every number on the page links back to the call it came from (turn on "Show the sources"),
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

### If Chief shuts down

The money stays in your account. Each Danger Zone account is your own Squads smart account, your wallet is its only
signer, and the trading key can only swap through Jupiter back into the account. Squads, the swap guard (which can no
longer change) and Jupiter all run without Chief.

What stops is trading, sales included. The trading keys exist only inside Chief's Worker (Chief's key as a Worker
secret, each plan's key encrypted in that plan's own storage), so with Chief's servers off an open holding has no
stop-loss and no exit. Withdrawing and removing the key are transactions Chief's server builds and your wallet signs:
with Chief gone you keep the right to both, but there is no button for them. There is no way yet to withdraw with
Chief completely gone; no page or script for it is built. Whether Squads' own app shows these accounts hasn't been
checked. A plan's trading key also holds a little fee SOL (0.02 SOL at setup, plus any top-ups) that only Chief can
send back to your wallet.

So a shutdown would go in this order:
1. Close new follows and new plans, and stop new buys: an empty `FOLLOW_WALLETS` stops new Breakout copies, an unset
   `PLAN_OPEN` closes new plans, and `PLAN_BUYS_STOPPED=1` stops every plan's buys. Sales and withdrawals go on.
2. Keep the site up for a stated period so owners can take their money out, and tell them.
3. Owners withdraw what their accounts hold (USDC or tokens) and remove the key; each plan sends its fee SOL back.
4. Only then turn off the servers and destroy the keys.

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
- `HELIUS_API_KEY`: reading wallets and sending transactions (without it, reads fall back to Solana's public RPC,
  which is rate-limited).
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

The link preview card (`public/og.png`, named by the Open Graph and X tags in `index.html`) is made from
`scripts/og-card.html` with the real logo files: after changing its wording or look, run `node scripts/make-og.mjs`.

HTTPS doesn't depend on a Cloudflare rule: the page and its files (`public/_headers`) and every Worker answer
(`src/worker/hsts.ts`) send `Strict-Transport-Security: max-age=2592000`, and a page that loads over plain http on a
real host moves itself to https before anything else runs (the first script in `index.html`; never on localhost,
`*.localhost`, `*.test` or a bare IP address). From an http page the agent's socket and every POST are refused as
cross-site.

The same places send the other browser protections: `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and a `Content-Security-Policy` that only
stops framing, `<base>`, plugins and forms posting elsewhere. The full policy (scripts, styles, images, connections)
is sent as `Content-Security-Policy-Report-Only` for now: it blocks nothing, and a browser's console lists anything it
would block. It allows the two inline scripts in `index.html` by hash, so after changing either one, put its new hash
in `src/worker/hsts.ts` and `public/_headers` (`npm test` fails until you do and says which).

To deploy your own copy (a Cloudflare account with Workers and Durable Objects):
1. Pick your own Worker name and put it everywhere `chief` names the Worker, or the deploy refuses or still deploys as
   `chief`: `name` in `wrangler.jsonc`; `ALLOWED` and the build path `dist/chief/wrangler.json` in
   `scripts/check-target.mjs` (the deploy guard); and `--name chief` in the `deploy` script in `package.json`.
2. Set each secret with `npx wrangler secret put <NAME>`.
3. Run `npm run deploy`.
4. For the Danger Zone, deploy the swap guard too (`programs/swap-guard/README.md`: `scripts/guard-build.sh`, then
   `scripts/guard-deploy.mjs`), or point `FOLLOW_GUARD_PROGRAM` at the deployed one, and set its variables
   (`src/worker/env.ts`). Without the guard's address the desks say the on-chain part is not configured; without
   `FOLLOW_WALLETS` nobody is allowed into Follow Breakout; without `PLAN_KEY_WRAP` there are no plans. With
   `PLAN_BUYS_STOPPED` set to `1`, no plan buys anything (rules that sell, and every money control, go on): set it with
   `wrangler secret put PLAN_BUYS_STOPPED` (value 1) and remove it with `wrangler secret delete PLAN_BUYS_STOPPED`, as
   a plain dashboard variable would be dropped by the next deploy.

## Limits

Chief is free, so the expensive work happens about once a day per person, and its result is **saved**: opening it
again that day shows the saved result, free and uncounted. Only new expensive work counts. A person is your signed-in
wallet; if you aren't signed in, it's your network (your IP address, or your IPv6 /64; sign-ins, new wallets and plan token checks per network count a
whole IPv6 /48). Days are UTC days (they end at
00:00 UTC); the page shows each count next to its button ("1 left today", "Used today, resets at 7:00 PM", in your own
time), all of them under **Your limits** at the bottom of every page, and when each saved result was made ("Chief's look
from 2:14 PM"). A refused request, or one that started no new work, is given back.

| | Signed in | Not signed in |
|---|---|---|
| Chief's automatic check of your own wallet (every 4 hours) | not counted | — |
| Run now on your own wallet | 1 a day | — |
| Look at another wallet you paste | 1 a day per wallet, at most 5 different wallets a day | the same, at most 3 different wallets a day per network |
| Open an example wallet (the demo or a sample) | free, not counted | free, not counted |
| Why? on a holding | 1 a day per holding (the answer is saved for the day); at most 30 different holdings a day | the same, at most 10 a day |
| Claude reading a standing order | 1 a day per order text (Confirm uses that reading); at most 20 different orders a day | — |
| Looks from one network, everyone on it together | 75 a day | 75 a day |
| Trade quotes (not runs, so a trade never gets stuck) | 30 an hour | — |
| Cards built to sign | 30 an hour | — |
| Receipt checks | 60 an hour | 30 an hour |
| Sign-ins | 10 a day per wallet; 20 an hour per network | 20 an hour per network |

Signing in or opening the page starts a fresh look only when the last one is older than the wallet's check interval
(`CHECK_INTERVAL_S` in `src/worker/schedule.ts`, now every 4 hours); otherwise you see the saved look.

- **Example wallets are free to open.** The demo and sample wallets on the home page take none of your looks and none
  of your network's, and work when you have none left. Everyone sees the same saved look: a visit starts a fresh one
  only when the example's last look began 4 hours ago or more (`PUBLIC_LOOK_GAP_MS`, the same check interval as every
  wallet's own), however many people open it. While an example is awake its own check every 4 hours keeps it fresh, so
  visits only fill a gap or wake one that slept a week without visits (that first visit looks at once); at most 6 visit
  looks a day per example, besides its own checks and the price watcher's wake-ups. What they spend counts against the
  looks-at-others share below. A visit also reads the example's trading ("This wallet's trading habits") once a day,
  a few seconds after the visit and never slowing it, from the same share; when that share is used up, the panel says so.

- **New wallets:** at most 25 new wallets a day sign in from one network. Chief starts up to 50 new agents a day
  in all; past that a new wallet still signs in, and its scheduled checks start at the next 00:00 UTC (the page says
  when), taking from that day's 50; if that day is full too, it waits for the next. Until then it looks when you open
  the page or tap Run now. A wallet that signed in before is never held back.
- **The shared daily budget** (Claude $25, CoinGecko 15,000 credits, Helius 7,000 credits a day) is spent by everyone
  together. Looks at wallets other than your own (signed in or not, the demo and sample wallets too, and Why? on them)
  may use at most 40% of each, so your own wallet's runs, the regular checks, cards and trades always keep the rest. Receipt checks don't draw on that share. When CoinGecko or Helius is used up, looks, regular checks,
  Why? and trade quotes pause until 00:00 UTC, and the page says when they start again in your time. When Claude is used
  up, Chief writes in plain wording until then.
- A refused request answers `429` (or `503` when the shared budget is used up) with `Retry-After`. `GET /api/limits`
  returns your own counts: for each limit `used`, `limit`, `window` and `resetsAt`.
- **The Danger Zone's own allowances.** The follow desks (Breakout and plans) have their own 3,000 Helius credits a day
  (the shared Helius plan is 10,000 in all: 7,000 above, 3,000 here), so desks and wallet agents can't use up each
  other's. Every Solana request a desk makes is counted as it is made. When the desks' allowance is used up, there are
  no new buys and no scheduled account reads until 00:00 UTC, and the desk's page says so; what protects money is never
  held back by any cap: sales, stop-losses and backstops (with the reads they need), and the owner's controls
  (withdraw, stop, revoke, putting the stop flag back). The shared price watcher keeps 2,000 of the day's CoinGecko
  credits that only it may spend, so stop-losses and rules always have prices. Jupiter calls are counted too.
- **A Breakout copy's buy rules** (what each copied buy must clear; sales are never held back by any of them): Breakout's
  own pick is trusted, so there are no market tests of our own (liquidity, age, holders, top ten, category) and missing
  market facts never refuse a copy. The mint's mint and freeze authority must be off, except for the issuers Bumpwise's
  engine allows (the same list, in `src/core/follow/rules.ts`): wrapped and bridged majors (cbBTC, Wormhole's WETH,
  WAVAX, WBTC and SPX, ZEC, wNEAR, HYPE) whose every authority set is one of their issuer's keys, and program minters
  (ORE, ORCA) whose mint authority is exactly their minter's key and which have no freeze authority. Token-2022 tokens are refused for a transfer hook, a permanent delegate, pausable,
  non-transferable, new accounts starting frozen, or a transfer fee over 1%; other features pass. Buying and selling
  back at our size may lose at most 1% on Jupiter's quotes (with the test sale simulated through the sell permission),
  a buy asks for at most 1% slippage, our price may be at most 1.5% over Breakout's fill and must stay above
  Breakout's stop, and a ticket older than 5 minutes is never chased. Plans keep their own, fuller token rules.
- **The on-chain limits** (the most one buy may spend and the most all buys may spend a day) are chosen at setup and
  can be changed later by the owner ("Change limits" in the account's Manage sheet, both Breakout and plans): the
  owner's wallet signs the old buy permission's removal and a new one with the new numbers (one transaction, or two
  when they don't fit; nothing is bought in between, sales go on). The sell permission, the money, the stop flag and
  who controls the account are untouched. Bounds: at least $1 a swap and never more than the day; Breakout up to $1,000
  a day and $250 a swap (as at setup); a plan up to $100 a day, its beta limit, even above what it holds (at setup a
  plan's daily cap can't exceed its deposit). The new permission starts a fresh day on chain; Chief's
  own daily setting keeps counting the last 24 hours, and the owner's settings are lowered to fit new lower limits but
  never raised by a change.
- **Remove the key** (revoke) removes every live permission of the account, found from the smart account's own
  numbering, not only the two on record; about fourteen fit one transaction, and any more go in a second. After a revoke
  is sent, no change of the buy permission is sent or recorded, and the page shows a problem (never "revoked") while any
  permission is still live.
- **Plan token checks** (naming tokens, setting up a plan, changing its tokens): 300 a day for everyone together, at
  most 60 of them from one network and 30 from one wallet; they need plans open to the wallet (`PLAN_OPEN`) and the
  plan's warning accepted. A wallet may ask for 20 token checks an hour.
- **Plans' public facts** (`GET /api/public/plans`, no sign-in): whether new plans are open to everyone (`PLAN_OPEN`
  exactly `1` and plans configured), the plan account cap (`PLAN_ACCOUNT_CAP`, 25 unless set) and how many are taken,
  nothing else; read once a minute for everyone, 120 asks an hour from one network. The Danger Zone shows them before
  anyone signs in, with the beta's other facts: a plan holds at most $100, no fee from Chief, not audited.
- **Pushes from Bumpwise:** at most 120 a minute from one address, cut before any signature is checked; only verified
  pushes count toward the 60 a minute Bumpwise may send, and refused ones have their own limit of 30 a minute.
- **Price alerts:** the watcher's 100 shared slots go first to the owners who last visited signed in; the demo and
  sample wallets share 10 slots below every owner.

Known and accepted: the 40% share is checked before a look, so looks already under way can take it a little past 40%;
a look's Claude spend is measured as the change in that wallet's agent's day spend over the look, so anything else that
agent spends on Claude in those seconds (for the demo and sample wallets, their own regular check) is counted in it; and two first sign-ins of one wallet at the same
moment both take a new-wallet count.

The numbers live in one table, `src/worker/limits.ts`.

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

Built by [Bumpwise Traders](https://bumpwise.dev) · Powered by [CoinGecko API](https://www.coingecko.com/en/api)
