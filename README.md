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
wallet holding a spread of well-known Solana tokens, read-only.

<img src="docs/screenshots/1-phone-example.png" alt="The default example on a phone: a mixed portfolio, read-only, its total and today's change, then its strongest finding in large type: it paid about $26,153 for what it bought and still holds of 22 tokens, and that is worth $21,101 now; then a card on the tokenized stock it holds while the US market is closed" width="320" />

## Judges: 2 minutes

No wallet, no sign-in, no key. The examples are real public wallets, so their figures change from day to day.

**Three things to try:**

| Open | What to look for |
|---|---|
| [The default example](https://chief.bumpwise.trade/?w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | The line under the total: the wallet's strongest finding, in dollars. Then tap **Why it moved** on a holding: the cause when Chief found one, and everything it checked. Its trading habits are beside it, in dollars. |
| [The run console](https://chief.bumpwise.trade/?inside=1&w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | Every CoinGecko, Helius and Claude call behind that look, with its status, time and cost (on Dec 13: "70 calls · CoinGecko 20 cr · Helius 3 cr · Claude $0.012"). Turn on **Sources** in the header to trace a number to its call. |
| [Chief acting, with sample data](https://chief.bumpwise.trade/?mock=1): tap **See an example wallet** | What Chief does once a wallet is yours, shown on made-up holdings with every signature simulated and nothing sent: tap **Trade** on a holding for a swap that is quoted and checked before you would sign, open **Alerts** for alerts written in plain words beside what Chief read each one as, and open the cards that need the owner. |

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
its cause (1).

Ten more to try, the full check and the beta's facts: [docs/judges.md](docs/judges.md).

## Docs

Everything moved out of this page is in `docs/`, in full:

- [docs/judges.md](docs/judges.md): ten more things to try, Chief's own check, the beta's facts
- [docs/how-it-works.md](docs/how-it-works.md): what it does, how it differs from a dashboard, who does what (Claude,
  Chief's code, Solana), how it fits together
- [docs/features.md](docs/features.md): every feature, other services and how it's built
- [docs/coingecko.md](docs/coingecko.md): every CoinGecko endpoint, and where its data changes a decision
- [docs/solana.md](docs/solana.md): Solana in full
- [docs/set-your-plan.md](docs/set-your-plan.md) and [docs/follow-breakout.md](docs/follow-breakout.md): the Danger
  Zone, step by step
- [docs/real-trades.md](docs/real-trades.md): real trades on chain
- [docs/screenshots.md](docs/screenshots.md): screenshots from the live site
- [docs/run-it-yourself.md](docs/run-it-yourself.md): setup, keys, tests
- [docs/deploy.md](docs/deploy.md): deploying your own copy
- [docs/limits.md](docs/limits.md): limits in full
- [docs/shutdown.md](docs/shutdown.md): the full shutdown plan
- [docs/changelog.md](docs/changelog.md): what's new since Dec 1, and the Dec 12 to 15 changes
- [docs/security-headers.md](docs/security-headers.md): HTTPS and browser protections
- [docs/receipts.md](docs/receipts.md): receipts and the run fingerprint

## How the CoinGecko API is used

CoinGecko is the agent's main data source. Onchain: token and pool details, simple token prices and the live WebSocket
stream, the wallet's profit and loss and its trades, pool trades, holders over time, categories' pools, liquidity events
and candles. Also `/coins/markets`, `/simple/price`, `/news`, `/insights`, `/search` and the tokenized-asset (`/rwas`)
endpoints.

Where its data changes what Chief does ([in full](docs/coingecko.md#where-coingeckos-data-changes-a-decision)):

| CoinGecko's figure | What Chief does with it |
|---|---|
| Its price, against Jupiter's quote | Refuses a trade from the Trade tab or a card, or a Danger Zone buy, when more than 10% apart |
| Pool money, authorities, trust score, top-10 holders | Offers an exit card only on two or more warning signs |
| No coin page, and pools far smaller than the holding | Leaves the holding out of the total |
| The asset's price and its other tokens | Tells a tokenized stock's own move from its token's thin market |
| A token's liquidity, age and holders | Refuses a plan's buy of a token whose market is too thin or too new |

Full detail: [every CoinGecko endpoint](docs/coingecko.md).

## How Solana is used

- **Reading the wallet** through Helius RPC; **Sign In With Solana** to connect, and your wallet's keys never reach
  the server.
- **Transactions you sign:** revoke a token approval, exit to USDC, trade from the Trade tab, close empty accounts.
- **The Danger Zone on chain:** a Squads smart account your wallet alone controls, two narrow permissions for its
  trading key, the swap guard and a stop flag.

In full: [docs/solana.md](docs/solana.md).

## The Danger Zone

A second product, opt-in, at [/danger](https://chief.bumpwise.trade/danger): **real money, a beta, not audited.** Chief
trades for you, without asking each time, from a separate account your wallet owns: a Squads smart account whose only
owner is your wallet. Only your wallet can take money out. Chief charges no fee. Not audited: you can lose what you put in.

**An early beta.** On Dec 15 the Danger Zone showed 1 of its 25 plan accounts taken, and the builder's own account had
copied 9 Breakout trades with real money ([on chain](docs/real-trades.md)).

Step by step: [Set your plan](docs/set-your-plan.md) · [Follow Breakout](docs/follow-breakout.md) · [Real trades](docs/real-trades.md).

## Run it yourself

You need Node 22.12 or later (`engines` in `package.json`; developed and tested on Node 24). No keys and no Cloudflare
account are needed to try it: `npm run dev` runs the Worker and its Durable Objects locally.

```bash
npm install                 # about 10 s
npm test                    # about 14 s: 1,213 unit tests, no network
cp .env.example .dev.vars   # leave it empty to try it; add keys for real data
npm run dev                 # http://localhost:5173
npm run test:e2e            # 395 end-to-end tests: the real Worker and agents in workerd, a fake outside world, and Chrome if installed
```

Keys for real data, the other tests, and deploying your own copy: [docs/run-it-yourself.md](docs/run-it-yourself.md).

## Limits

Chief is free, so the expensive work happens about once a day per person, and its result is saved: opening it again
that day shows the saved result, free and uncounted. Limits in full: [docs/limits.md](docs/limits.md).

## If Chief shuts down

The money stays in your account: each Danger Zone account is your own Squads smart account and your wallet is its only
signer. There is no way yet to withdraw with Chief completely gone; no page or script for it is built. The full plan:
[docs/shutdown.md](docs/shutdown.md).

## Licence

Everything here is copyright Bumpwise Traders, public to read and to run for evaluation (including by the hackathon's
judges); any other use needs written permission ([LICENSE](LICENSE)). The swap guard in `programs/swap-guard` is under
the Apache License 2.0, and `src/web/qr.ts` keeps its MIT notice from Project Nayuki's QR Code generator.

---

Built by [Bumpwise Traders](https://bumpwise.dev) · Powered by [CoinGecko API](https://www.coingecko.com/en/api) · Data by CoinGecko API
