# Chief's limits

Moved here from the README. The numbers live in one table, `src/worker/limits.ts`.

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

## Known and accepted

The 40% share is checked before a look, so looks already under way can take it a little past 40%;
a look's Claude spend is measured as the change in that wallet's agent's day spend over the look, so anything else that
agent spends on Claude in those seconds (for the demo and sample wallets, their own regular check) is counted in it; and two first sign-ins of one wallet at the same
moment both take a new-wallet count.

The numbers live in one table, `src/worker/limits.ts`.
