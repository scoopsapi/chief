# How the CoinGecko API is used, in full

Moved here from the README, which keeps the decisions CoinGecko's data changes.

CoinGecko is the agent's main data source. Every page's footer carries "Powered by CoinGecko API" with CoinGecko's
logo. With `?inside=1`, every number on the page links back to the call it came from (turn on the **Sources** switch),
and the run console lists each call under "Data by CoinGecko API".

| Endpoint | What for |
|---|---|
| `/onchain/networks/solana/tokens/multi/{addresses}` | Price, liquidity and top pool of every token the wallet holds |
| `/onchain/simple/networks/solana/token_price/{addresses}` | Price and 24-hour change for the holdings view, the watcher's minute-by-minute checks (up to 100 tokens a call), and the Trade tab's fresh price when the watcher has none |
| WebSocket `stream.coingecko.com/v1` (`OnchainSimpleTokenPrice`) | Live prices while the page is open |
| `/onchain/wallets/{address}/pnl` | What the wallet paid for what it holds: the headline "paid against now" finding, "paid on average" in a holding's answer, standing orders like "tell me if it's down 50% from what I paid", and the all-time win rate in "Your trading" (only tokens bought and then sold, and only when CoinGecko's answer covers every token; otherwise that line is left out) |
| `/onchain/wallets/{address}/pnl` with `sort=unrealized_pnl_usd_desc` | A second page, held tokens first, when the first page (best realized first) was partial and left out a token the wallet still holds: a busy wallet's holdings still get their buy price |
| `/onchain/networks/solana/wallets/{address}/trades` | "Your trading": the wallet's own swaps over the last 30 days (at most 5 pages of 300, once a day), for hold times, sales, buy-backs and adds to falling tokens; the same, read-only, for each example wallet |
| `/coins/markets` | SOL's price and 24-hour change (CoinGecko's main market data for the coin, never an onchain pool's figure), and how the coin behind a wrapped token, or the other companies' tokens for a tokenized stock, moved over a day, a week and a month |
| `/simple/price` | The prices of the other companies' tokens for a tokenized stock |
| `/onchain/networks/solana/tokens/{address}/info` | Safety details (mint and freeze authority, top-10 holders, GeckoTerminal score), categories and holder count |
| `/onchain/networks/solana/pools/multi/{addresses}`, `/pools/{pool}`, `/tokens/{address}/pools` | Pool liquidity, age and price moves, for the exit warning and the why |
| `/onchain/networks/solana/pools/{pool}/trades` | Who traded in the last 24 hours: one wallet behind the move, big sells against big buys |
| `/onchain/networks/solana/tokens/{address}/holders_chart` | Whether holders are arriving or leaving |
| `/onchain/categories/{id}/pools` | Whether the token's whole sector moved |
| `/onchain/networks/solana/pools/{pool}/liquidity_events` | Liquidity pulled from a pool |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Candles Claude may look at when deciding a card |
| `/news`, `/insights` | Recent news and insights about a token |
| `/search` | For a wrapped or bridged token, which coin it tracks (by symbol), to read that coin's news and insights |
| `/rwas/issuers/list`, `/rwas/issuers/{id}`, `/rwas/list`, `/rwas/{id}` | Which holdings are tokenized stocks, ETFs or commodities, who issues them, CoinGecko's price for the asset, and the other companies' tokens for it |

The Danger Zone uses the same client and the same daily budget:

| Endpoint | What for |
|---|---|
| `/onchain/simple/networks/solana/token_price/{addresses}` | `PriceWatch`: one call a minute for the tokens every desk needs, for stop-losses, take-profits and the backstops |
| `/onchain/networks/solana/tokens/multi/{addresses}`, `/tokens/{address}/info`, `/pools/multi/{addresses}` | The buy-side token checks before a copied or planned buy |
| `/onchain/networks/solana/tokens/multi/{addresses}`, `/onchain/simple/.../token_price/{addresses}`, `/tokens/{address}/info`, `/pools/{pool}/ohlcv/hour` | The plan form's market panel: a token's name, logo, price and 7-day chart |

Answers every wallet can share (token details, pools, the tokenized-stock directory) are cached in one Durable Object.
On Dec 13 the default example's look made 70 calls and spent 20 CoinGecko credits; a cached answer costs none.

## Where CoinGecko's data changes a decision

Each of these is code, with the threshold in one constant; the quoted words are what the person sees.

- **A trade you sign** (the Trade tab, an exit card, a standing order's sale card): Jupiter's quote is compared with
  CoinGecko's prices. More than 10% apart (`MAX_PRICE_GAP`, `src/core/policy.ts`) and it is refused: "Jupiter's price
  is N% away from CoinGecko's, above our 10% limit." With no CoinGecko price, it is refused too. The built transaction
  is checked again before you sign.
- **An exit card** needs two or more of four warning signs, all read from CoinGecko: the main pool down more than 40%
  in 24 hours, a mint or freeze authority still live, a GeckoTerminal trust score under 30, or the top 10 holders
  owning more than 60% (`src/core/detectors/exit.ts`).
- **The total**: a token CoinGecko has no coin page for, whose pools hold far less than it is shown at (under a
  fiftieth), is left out of the total (`THIN_MARKET_MULTIPLE`, `src/core/spam.ts`).
- **A tokenized stock**: its price against CoinGecko's price for the asset, and the other companies' tokens for it,
  tell "the share moved" from "this token's own market moved" (`src/core/rwa.ts`, `src/core/detectors/rwa.ts`).
- **Clean-up**: dust is burned only when CoinGecko prices it under $1; with no price it is kept.
- **The Danger Zone**: a buy whose quote is more than 10% from CoinGecko's price is not made ("Jupiter's price is N%
  away from CoinGecko's, above the 10% limit.", `src/core/follow/swap.ts`); a plan's rule buy may also pay at most
  1.5% above CoinGecko's price (3% for a thinner token); a plan only buys tokens that clear CoinGecko's liquidity, age
  and holder figures; a rule's sale waits while Jupiter is more than 10% from CoinGecko ("it fires once they agree");
  and a Breakout copy's backstop sells when CoinGecko's price sits 2% under Breakout's stop for 3 checks.
