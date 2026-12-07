# Chief by Bumpwise

**What's happening in your Solana wallet, and why.**

Your own AI agent checks your holdings every 4 hours, and right away when one moves sharply. When you open it, it tells you what changed since you last looked,
and why: one wallet dumped the token, the whole market sold off, or the tokenized stock moved because the share itself
did. Nothing happens without your signature.

Live: **https://chief.bumpwise.trade** · Built for the CoinGecko API × Superteam "Long Tail" hackathon (Consumer Apps).

![The landing page](docs/screenshots/1-landing.png)

## What it does

- **Your wallet first.** Every holding, SOL included, priced with its 24-hour move and how it compares with what you
  paid (CoinGecko's wallet profit and loss).
- **Since you last looked.** A short brief of what changed since your last visit; on the first visit of the day it is
  your daily brief. Claude writes it and code fills in every number, so no figure is ever made up.
- **The why behind every move.** For each big mover the agent checks recent trades (is one wallet behind it?), holders,
  news, the token's sector and its pool's liquidity. For a tokenized stock it also checks the other issuers' versions,
  to tell "the share moved" from "this token's thin market moved". Tap **Why?** on any holding to see what it found and
  everything it checked. When nothing explains a move, it says so.
- **The market backdrop.** Today's market read (fear and greed, SOL against its 50-day average, how many tokens rose)
  comes from Bumpwise Traders' public desk, along with their traders' notes on tokens they traded. It's credited
  wherever it appears.
- **Woken by moves.** Between the checks every 4 hours, a watcher reads prices every minute (and streams them while you look).
  It wakes your agent when something you hold moves 12% within 15 minutes.
- **Only what needs you.** Cards appear only when something calls for a decision:
  - a forgotten token approval someone could still use;
  - a position falling apart;
  - one of your own standing orders tripping, written in plain words ("tell me if MEANCOIN drops below $0.001").

  The transaction is built and checked before you see it, and you sign it in your own wallet.
- **Trade what you hold.** Each holding has a Trade tab: sell 25%, 50%, 100% or an exact amount, or buy more, against
  SOL or USDC, through one Jupiter swap that you sign. The quote is checked before you see it (slippage cap, price
  impact at most 5%, within 10% of CoinGecko's price, no fees), and you confirm before your wallet opens. The agent
  never trades on its own.
- **Your trading.** Once a day, from your own last 30 days of trades and your all-time profit and loss, it points out a
  few habits (holding losers longer than winners, selling before a token kept rising, buying back right after a losing
  sale, adding to positions that kept falling, one token taking most of your buys), each with its numbers and with SOL's
  own move alongside, and offers a matching standing order you can turn on. Never advice to buy or sell; only you see it.
- **Memory.** Set a card aside and say why, and the agent remembers. "Got it" sticks until something material changes.
- **Get SOL back, out of the way.** Rent sitting in empty token accounts waits behind the "Clean up" button (with its
  dollar amount) until you want it; you pick exactly which accounts go.

| | |
|---|---|
| ![Holdings and the brief](docs/screenshots/2-demo-holdings-and-brief.png) | ![Why it moved](docs/screenshots/3-why-it-moved.png) |

<img src="docs/screenshots/4-phone.png" alt="On a phone" width="300" />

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

CoinGecko is the agent's main data source. Every number on the page links back to the call it came from (turn on
"Show the sources"), and the page carries "Data by Coingecko API".

| Endpoint | What for |
|---|---|
| `/onchain/networks/solana/tokens/multi/{addresses}` | Price, liquidity and top pool of every token the wallet holds |
| `/onchain/simple/networks/solana/token_price/{addresses}` | Price and 24-hour change for the holdings view, and the watcher's minute-by-minute checks (up to 100 tokens a call) |
| WebSocket `stream.coingecko.com/v1` (`OnchainSimpleTokenPrice`) | Live prices while the page is open |
| `/onchain/wallets/{address}/pnl` | Your average buy price per token ("vs buy"), standing orders like "tell me if it's down 50% from what I paid", and your all-time win rate in "Your trading" |
| `/onchain/networks/solana/wallets/{address}/trades` | "Your trading": your own swaps over the last 30 days (at most 5 pages of 300, once a day), for hold times, sales, buy-backs and where your buys went |
| `/simple/price` | SOL's price, and the 24-hour change of a tokenized stock's other versions |
| `/onchain/networks/solana/tokens/{address}/info` | Safety details (mint and freeze authority, top-10 holders, GeckoTerminal score) and categories |
| `/onchain/networks/solana/pools/multi/{addresses}`, `/pools/{pool}`, `/tokens/{address}/pools` | Pool liquidity and price moves, for the exit warning and the why |
| `/onchain/networks/solana/pools/{pool}/trades` | Who traded in the last 24 hours: one wallet behind the move, big sells against big buys |
| `/onchain/networks/solana/tokens/{address}/holders_chart` | Whether holders are arriving or leaving |
| `/onchain/categories/{id}/pools` | Whether the token's whole sector moved |
| `/onchain/networks/solana/pools/{pool}/liquidity_events` | Liquidity pulled from a pool |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Candles Claude may look at when deciding a card |
| `/news`, `/insights` | Recent news and insights about a token |
| `/rwas/issuers/list`, `/rwas/issuers/{id}`, `/rwas/list`, `/rwas/{id}` | Which holdings are tokenized stocks, ETFs or commodities, who issues them, and the other issuers' versions |

Answers every wallet can share (token details, pools, the tokenized-stock directory) are cached in one Durable Object.
A typical check costs about 6 to 20 credits, and a "why" look about 8.

## How Solana is used

- **Reading the wallet:** every token account (Token and Token-2022, empty ones included) and the SOL balance, through
  Helius RPC.
- **Sign In With Solana,** with a signed-message fallback for wallets without it. Sessions are signed cookies, and no
  keys ever reach the server.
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

  The page only ever sends a card id. The model never sees or writes addresses or amounts.

## Other services

- **Anthropic (Claude Sonnet 5.5 and Haiku 5.5):** writes the brief and the card wording, decides which cards are
  worth showing, and reads standing orders written in plain words. Numbers are placeholders that code fills in, and
  Claude's wording may hold no web address or domain name (only bumpwise.dev, which Chief credits itself). A
  high-severity revoke or exit card with $100 or more at stake is always shown, in plain wording if Claude left it
  out; it never pushes out a standing-order card.
- **Helius:** Solana RPC (reads, simulation, priority fees, sending).
- **Jupiter:** swap routes for exit cards (no key needed).
- **Bumpwise Traders' public desk** (`bumpwise.dev/data/site.json`): the market read and trade notes. Public data,
  cached for 10 minutes and credited on the page.

## Run it yourself

You need Node 24 and a Cloudflare account (Workers and Durable Objects).

```bash
npm install
cp env.example .dev.vars   # then fill in your keys
npm run dev                # http://localhost:5173
```

Tests:

```bash
npm test            # unit tests (no network)
npm run test:e2e    # the real Worker and agents in workerd, a fake outside world, and Chrome if installed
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

To deploy your own copy:
1. Change the Worker `name` in `wrangler.jsonc` and in `scripts/check-target.mjs` (the deploy guard only allows one
   name).
2. Set each secret with `npx wrangler secret put <NAME>`.
3. Run `npm run deploy`.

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
  looks-at-others share below.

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
  anyone signs in, with the beta's other facts: at most $100 a plan, no fee from Chief, not audited.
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
- **The page:** React 19, Vite and Wallet Standard.

## What's new

Everything in this repository was written during the hackathon (first commit Dec 2, 2026); it doesn't extend an
earlier codebase. The only outside piece it relies on is Bumpwise Traders' public data file. Bumpwise is the author's
separate project; the file is read over HTTPS like any visitor would, and no Bumpwise code is used.

---

Built by [Bumpwise Traders](https://bumpwise.dev) · Data by [Coingecko API](https://www.coingecko.com/en/api)
