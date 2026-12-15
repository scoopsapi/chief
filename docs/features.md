# What Chief does, in full

Moved here from the README, which keeps a short version. Checked against the code on Dec 12, 2026.

- **The strongest finding first.** At the end of every look and check, Chief picks a wallet's strongest real finding
  (`src/core/topFinding.ts`) and shows it under the total, with up to two more. In order: a holding Chief left out of
  the total, or one too big for its market; then the largest in dollars of what the wallet paid against what it is
  worth now, the last day's move with a cause found, and money put into tokens that kept falling; then other trading
  habits; one token being most of the wallet; a tokenized stock's own asset moving; and, on your own wallet only, SOL
  sitting in empty accounts. Each line is written by code, never by Claude, and each of its figures is saved with the
  calls it came from. When nothing stands out, Chief says so once, and no holding gets a filler line.
- **Chief caught this.** The sharp moves the watcher caught in the last 7 days, each with when and its cause, and how
  many times Chief has checked the wallet. Hidden until it has caught something.
- **Your wallet first.** Every holding, SOL included, priced with its 24-hour move. Inside a holding's answer, what you
  paid on average and how it has done since (CoinGecko's wallet profit and loss).
- **Since you last looked.** A short brief of what changed since your last visit (for a wallet that isn't yours, over
  the last 24 hours). Claude writes it and code fills in every number. A mover gets a line only when Chief found a
  reason; the brief never restates the total.
- **The why behind every move.** For each big mover the agent checks recent trades (is one wallet behind it?), holders,
  news, the token's sector and its pool's liquidity and age. For a tokenized stock it also checks the other companies'
  tokens for the same asset, to tell "the share moved" from "this token's thin market moved". A line sits under the
  holding only when Chief found a cause or a comparison; **Why it moved** opens the answer and everything it checked.
  When nothing explains a move, the answer says so in one line.
- **The market backdrop.** One plain line ("Market mood: very fearful. SOL is below its usual level.") from Bumpwise
  Traders' public desk, credited where it appears.
- **Woken by moves.** Between the checks every 4 hours, a watcher reads prices every minute (and streams them while you
  look). It wakes your agent when something you hold moves 12% within 15 minutes.
- **Only what needs you.** Cards appear only when something calls for a decision or is worth knowing:
  - a forgotten token approval someone could still use;
  - a position falling apart (two or more warning signs);
  - one of your own standing orders tripping, written in plain words ("tell me if MEANCOIN drops below $0.001");
  - why a holding jumped or fell, when a sharp move woke the agent (information, nothing to sign);
  - a tokenized stock, ETF or commodity you hold worth $5 or more: who issues it, its price against CoinGecko's price for
    the asset, a lower-priced token for the same asset from another company when there is one, and whether the US
    market is open (information, nothing to sign).

  When a card has something to sign, the transaction is built and checked before you see it, and you sign it in your
  own wallet.
- **Trade what you hold.** Each holding has a Trade tab: sell 25%, 50%, 100% or an exact amount, or buy more, against
  SOL or USDC, through one Jupiter swap that you sign. The quote is checked before you see it (slippage cap, price
  impact at most 5%, within 10% of CoinGecko's price, no fees), and you confirm before your wallet opens. Outside the
  Danger Zone, the agent never trades on its own.
- **Your trading.** Once a day, from your own last 30 days of trades and your all-time profit and loss, it points out a
  few habits (holding losers longer than winners, selling before a token kept rising, buying back right after a losing
  sale, adding to positions that kept falling, one token taking most of your buys, and the all-time win rate counted
  only on tokens you bought and then sold), each with its numbers and with SOL's own move alongside, and offers a
  matching standing order you can turn on. Never advice to buy or sell. The example wallets show theirs too, read-only,
  worded for "this wallet", with nothing to turn on. A wallet that trades like a bot gets one line saying so instead.
- **Memory.** Set a card aside with **Not this one** and tap why; code turns the answer into a rule
  (`src/core/memory.ts`). Too small on a clean-up, exit or trim card raises that kind's size bar by half (approving one lowers it 10%); Holding
  long term stops exit and trim cards for that token for 30 days; Not now pauses that kind of card for a day, Wrong for
  a week. The rules show under "What Chief remembers" on your own wallet, where you can forget any of them. Claude may
  give one as the reason for a card, but it never changes what code proposes. "Got it" on an information card keeps it
  away until something material on it changes.
- **Get SOL back, out of the way.** The SOL deposit sitting in empty token accounts waits behind the "Clean up" button
  (with its dollar amount) until you want it; you pick exactly which accounts go.
- **The Danger Zone (opt-in, real money, a beta).** Chief trades for you from a separate account your wallet owns:
  see the README's Danger Zone section.

## Inside Chief

The app keeps internals out of a normal user's way. Add `?inside=1` to any address (or follow "Watch a look, call by
call" on the How Chief works page, `/how`) to see them: the run console with every API call of a look (source,
endpoint, status, time or cache age, credits and Claude's cost), each number's call under the **Sources** switch, call
ids in each card's Why?, and the raw wallet or Solana error under a plain one. Receipts
(`/r/<agent>/<run>?tx=<signature>`) lead with what was signed; "How this is verified" shows the fingerprints
([how the fingerprint is made](receipts.md)).

## Other services

- **Anthropic (Claude Sonnet 5.5 and Haiku 5.5):** Sonnet decides which cards are worth showing and words them (it may
  look up a token's details, its pool's candles and news while deciding), writes the "since you last looked" brief,
  and words the "Your trading" lines. Haiku reads standing orders and Danger Zone plan rules written in plain words
  (picking from fixed lists that code checks field by field). The reason you give when you set a card aside is one of
  four choices you tap (Not now, Too small, Holding long term, Wrong); no model reads it.
  Numbers are placeholders that code fills in, and Claude's wording may hold no web address or domain name (only
  bumpwise.dev, which Chief credits itself). A high-severity revoke or exit card with $100 or more at stake is always
  shown, in plain wording if Claude left it out; it never pushes out a standing-order card. The headline findings are
  code's own sentences: Claude does not write them.
- **Helius:** Solana RPC (reads, simulation, priority fees, sending).
- **Jupiter:** swap routes and quotes (no key needed) for exit cards, standing-order sales and the Trade tab, and for
  every Danger Zone swap, including the test sale simulated before each buy.
- **Bumpwise Traders' public desk** (`bumpwise.dev/data/site.json`): the market read and trade notes, cached for 10
  minutes and credited on the page; and, for Follow Breakout, Breakout's trades, read from the same file every minute
  and, when configured, from a signed push (`POST /api/follow/events`, Ed25519, checked against `FOLLOW_PUSH_PUBKEY`).
  The push's sender is part of Bumpwise, not of this repository.

## How it's built

- **Cloudflare Workers:** one Worker serves the page and the API.
- **Durable Objects:**
  - `ChiefAgent` (Cloudflare Agents SDK), one per wallet, with its own SQLite: the schedule (every 4 hours), holdings
    snapshots kept for 30 days, the headline findings and what it caught, memory and standing orders, and live state
    streamed to the page.
  - `Watcher`: price polling and the live stream.
  - `Budget`: daily caps for Claude, CoinGecko and Helius.
  - `SharedCache`: answers shared across wallets.
  - `FollowDesk`: the Danger Zone, one per owner and account (`follow-<owner>` for Follow Breakout, `plan-<owner>` for
    a plan): a pass a minute by alarm, its rules, buys, sells and backstops, and a journal that records each
    transaction before it is sent so a restart never sends one twice.
  - `PriceWatch`: one shared price read a minute for every desk.
- **The swap guard:** a small Rust program (`programs/swap-guard`, on pinocchio), built reproducibly in Docker.
- **The page:** React 19, Vite and Wallet Standard.
