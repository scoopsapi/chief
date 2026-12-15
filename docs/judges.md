# More, if you have time

**No wallet?** [See an example](https://chief.bumpwise.trade/?w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q): a real
wallet holding a spread of well-known Solana tokens, read-only. On Dec 13 it opened with: *"This wallet paid about
$26,153 for what it bought and still holds of 22 tokens, at its average buy prices. That is worth $21,101 now (−19%)."*

| Open | What to look for |
|---|---|
| [Costly trading habits](https://chief.bumpwise.trade/?w=48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q) | Open **This wallet's trading habits**: habits such as holding losers longer than winners, buying back after a losing sale or adding to tokens that kept falling, each with its dollar figures and SOL's own move over the same days. On your own wallet most come with an alert you can turn on, such as "Tell me if any single token grows past 30% of my wallet". Examples are read-only. |
| [A tokenized stock](https://chief.bumpwise.trade/?w=845fgxjLvGpdW3Wj8A6t94NCgvSPhBqpmhujkS62igpv) | What it paid for the stock tokens it bought against what they're worth now, and a card with the issuer, the price against CoinGecko's price for the stock, and whether the US market is open. |
| [Any wallet](https://chief.bumpwise.trade): paste an address | Yours or anyone's, read-only, in about 25 seconds; three a day without signing in. |
| [Memory](https://chief.bumpwise.trade/?mock=1&w=MockDemoWa11et11111111111111111111111111111) (sample data) | Tap **Not this one** on a card: the sample asks what Chief should remember (Not now, Too small, Holding long term, Wrong). On a real wallet, code turns the answer into a rule for later cards (Holding long term: no exit or trim cards for that token for 30 days), and **Got it** keeps an information card away until something on it changes. [More](features.md) |
| [Always watching](https://chief.bumpwise.trade/?mock=1&w=MockDemoWa11et11111111111111111111111111111) (sample data) | **Chief caught this**: sharp moves Chief caught, with a cause where it found one (on the sample, "MOSSY +23% in 15 min" names the one wallet that bought; "BONK +9% in 30 min" gives none). On a real connected wallet Chief checks every 4 hours, reads prices every minute, and on a 12% move within 15 minutes looks into it at once (trades, holders, news, sector, pool). **Alerts**, your standing orders in plain words, are checked on every run. |
| [CoinGecko changing a decision](coingecko.md#where-coingeckos-data-changes-a-decision) | A trade from the Trade tab or a card, or a Danger Zone buy, is refused when Jupiter's quote is more than 10% from CoinGecko's price; an exit card needs warning signs read from CoinGecko; a token with no CoinGecko coin page and a near-empty market is left out of the total. The sample plan below shows a buy not made for this reason. |
| [Set your plan](https://chief.bumpwise.trade/danger/plan?mock=1&plan=running) (optional, real money; this link shows sample data) | Chief carrying out your own rules, written in a form or in your own words, from an account your wallet owns (at most $100 during the beta). The sample shows a running plan: each rule written out exactly as Chief reads it, what it has done, and every trade tied to the rule behind it. Under **Latest**, a buy it skipped says why: "LUMEN's quote was 14% from CoinGecko's price, more than the 10% allowed, so nothing was bought." The real page is [/danger](https://chief.bumpwise.trade/danger). [Step by step](set-your-plan.md) |
| [Follow Breakout](https://chief.bumpwise.trade/danger/breakout) (invite-only, real money) | Breakout, an AI trader by Bumpwise Traders, and its public record on paper. Chief copies each new Breakout trade that clears its checks into an account your wallet owns; the builder's own account has done so with real money since Dec 4. [Step by step](follow-breakout.md) |
| [Real trades on chain](real-trades.md) | That account's 9 copied trades, each buy and sale linked on Solscan: each one signed only by the account's trading key and run through Squads, the swap guard and Jupiter. |
| [The swap guard](https://solscan.io/account/35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ) | A small Rust program on mainnet that checks every Danger Zone swap before and after it runs. Its upgrade authority is removed, so it can never change, and `scripts/guard-build.sh` rebuilds it byte for byte. [Its README](../programs/swap-guard/README.md) |

**Chief's own check (Dec 12, 2026).** We ran Chief's code on 50 public Solana wallets: the four example wallets of
the time and 46 found through recent trades in CoinGecko pools. 13 traded like bots and 7 were nearly empty, which left
30 ordinary wallets. On 25 of those 30, the rule that now picks a wallet's headline found something to lead with: what
it paid against what it's worth now (7), a costly trading habit (10), one token being most of the wallet (3), a
tokenized stock's own asset moving (2), a holding left out of the total or too big for its market (2), a day's move with
its cause (1). For the other 5, Chief says once that nothing stands out. `test/topFinding.table.test.ts` replays the
rule on those 30 wallets' records.

**An early beta.** On Dec 15 the Danger Zone showed 1 of its 25 plan accounts taken, and the builder's own account had
copied 9 Breakout trades with real money ([on chain](real-trades.md)).
