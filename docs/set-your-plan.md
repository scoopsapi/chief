# Set your plan, step by step

Set your plan is the Danger Zone's first way in: your own rules, carried out from an account your wallet owns. **Real
money, a beta, not audited: you can lose what you put in.** During the beta a plan holds at most $100 (everything you
put in counts), at most 25 plan accounts can exist, and Chief charges no fee.

To see it without a wallet, open the sample:
[a running plan](https://chief.bumpwise.trade/danger/plan?mock=1&plan=running) (made-up account, tokens and
signatures; nothing is sent). The switches at the top show its other states, among them the warning, not set up,
paused, stopped, a rule to confirm and a refused rule. The real page is
[/danger/plan](https://chief.bumpwise.trade/danger/plan).

## 1. Set up the account (your wallet signs)

- Your wallet makes a [Squads](https://github.com/Squads-Protocol/smart-account-program) smart account whose only
  signer is your wallet, and moves the USDC you choose into it: $1 to $100 (`PLAN_MAX_DEPOSIT_USD`,
  `src/core/follow/contract.ts`).
- You pick the tokens the plan may buy (1 to 7, `PLAN_MAX_BUY_MINTS`) and two limits: the most all buys may spend in a
  day (no more than what you put in) and the most one buy may spend (no more than the day). The form starts at $20 in,
  $10 a day and $5 a swap (`PLAN_DEFAULTS`).
- The plan gets a trading key of its own, holding two narrow Squads permissions:
  - **buy:** USDC into one of the plan's tokens, through Jupiter only, into the account itself, with a daily USDC
    spending limit written on chain;
  - **sell:** a token back into the account's own USDC, never capped, so a stop-loss always works.
- You send that key about 0.02 SOL for its network fees (`PLAN_GAS_LAMPORTS`).
- A stop flag is made: a token account only your wallet can fill. While it holds anything, every swap is refused on
  chain.

## 2. Write a rule, in a form or in your own words

Rules can sell (stop-losses, take-profits, a dated sale, trimming a holding that grew too big) and buy (a dip buy at or
under a price, a weekly buy). Up to 10 rules (`MAX_RULES`).

1. You write, say, "sell half of anything up 40%".
2. Code refuses at once any words that would move money out ("transfer", "withdraw", "send" and the like): rules only
   buy with the account's USDC and sell back into it (`src/core/follow/ownerRules.ts`).
3. Claude (Haiku 5.5) reads the words into fixed choices: one of seven triggers, one of three actions, a token from a
   list code gives it, and numbers. It can also refuse. It cannot add anything else: its answer must fit a fixed
   schema.
4. Code checks every field and combination (a drop between 1% and 99%, a buy only of a token the plan lists, a date in
   the future, and so on). Then code, not Claude, writes back what it understood under **Chief reads it as**; here:
   "When any token the account holds is up 40% or more from what the account paid (it must hold for 2 one-minute checks
   in a row), Chief will sell 50% of that token."
5. Nothing is on until you confirm that sentence (**Turn this rule on**). What runs is the checked rule, never Claude's
   reading.

## 3. Chief carries it out

- The plan's desk checks every minute while it has something to watch, with prices from one CoinGecko read about
  once a minute, shared by every desk. A price rule fires only when the price holds for two checks in a row.
- Before any buy, code checks the token (mint and freeze authority, risky Token-2022 features, and CoinGecko's
  liquidity, age and holder figures), sizes the buy inside your limits, and checks Jupiter's quote: at most 5% price
  impact, within 10% of CoinGecko's price, and at most 1.5% above CoinGecko's price (3% for a thinner token). A buy and
  sale back is simulated first. Anything that fails is not bought, and the journal says why.
- A rule's sale waits while Jupiter's price is more than 10% away from CoinGecko's, and fires once they agree.
- On chain, each swap goes through Squads, the [swap guard](../programs/swap-guard/README.md) checks it before and after
  (one known Jupiter swap, what it buys must arrive, a buy no bigger than the per-swap maximum, nothing while the stop
  flag is raised), and Jupiter makes it.
- The plan page shows each rule written out, how many times it fired, the account's value over time, and every trade
  with the rule behind it and its Solscan link. In the sample, under **Latest**: "LUMEN's quote was 14% from
  CoinGecko's price, more than the 10% allowed, so nothing was bought."

## 4. You stay in control (your wallet signs each)

Pause the plan, stop everything (raise the stop flag), withdraw, change the limits, or remove the trading key. Only
your wallet can take money out. If Chief shut down, the money would stay in your account: see
[If Chief shuts down](shutdown.md).
