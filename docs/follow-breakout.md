# Follow Breakout, step by step

Follow Breakout is the Danger Zone's second way in: Chief copies each new trade of Breakout into an account your wallet
owns. **Invite-only for now; real money, a beta, not audited: you can lose what you put in.** Chief charges no fee.

## 1. Breakout, on paper

Breakout is one of Bumpwise Traders' AI traders. In the words of the [Danger Zone
page](https://chief.bumpwise.trade/danger/breakout): "It buys Solana tokens breaking out of a range, sets a stop and a
target on each, and publishes every trade." Its record is paper trading: Bumpwise Traders' desk publishes every trade
in a public file (`bumpwise.dev/data/site.json`), with no money behind it. The page shows that record to anyone,
signed out. On Dec 15, 2026 it read: 44 closed trades, 16 won and 28 lost, −$14.15 on $4,515 traded (before fees).

## 2. The account (your wallet signs)

Only invited wallets can set one up (the Worker's `FOLLOW_WALLETS` list; unset, nobody). Setup is the same as a plan's
([Set your plan](set-your-plan.md), step 1): a Squads smart account whose only signer is your wallet, holding the USDC
you put in; a buy permission (USDC into a token through Jupiter only, with a daily USDC limit on chain) and a sell
permission (back into the account's USDC, never capped) for Chief's trading key; the swap guard; and a stop flag only
your wallet can raise. Its limits go up to $1,000 a day and $250 a swap.

## 3. How a trade is copied

- Chief reads Breakout's trades from the public file every minute, and from a signed push from Bumpwise when it is set
  up (`src/core/follow/feed.ts`, `push.ts`).
- A new Breakout buy becomes a buy for your account, but only if it clears every check (`src/core/follow/rules.ts`,
  `desk.ts`): Breakout's trade is no more than 5 minutes old; the token's mint and freeze authority are off (except the
  listed issuers in [limits](limits.md)) and it has no risky Token-2022 feature; buying and selling back loses at most
  1% on Jupiter's quotes, with the sale simulated; the price is at most 1.5% over Breakout's own fill, above Breakout's
  stop, and within 10% of CoinGecko's price. A buy that fails a check is not made; it is never chased later.
- When Breakout sells, the copy sells. Sales are never held back by a check: each try gets a fresh route and more room
  if the last one failed.
- Backstops, in case Breakout's sale is never seen: sell all when CoinGecko's price sits at least 2% under Breakout's
  stop for 3 checks, or 60 minutes after Breakout's own time limit.
- On chain, each swap goes through Squads and the [swap guard](../programs/swap-guard/README.md), which refuses a swap
  that is not one known Jupiter swap, that does not deliver the token, that spends over the per-swap maximum, or that
  comes while the stop flag is raised.

## 4. A real account doing it

The builder's own account has followed Breakout with real money since Dec 4, under the same rules; the Danger Zone page
shows it signed out, with a link to its trades on chain. Every one of its buys and sales, with Solscan links:
[Real trades on chain](real-trades.md).

## 5. You stay in control (your wallet signs each)

Pause, stop everything (raise the stop flag), withdraw, change the limits, or remove the key. Only your wallet can take
money out. See [If Chief shuts down](shutdown.md).
