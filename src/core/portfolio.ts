// What the wallet holds and what it is worth, from one run's snapshot: the rows the page lists, the total, and the
// 24-hour change. Also the compact record each run stores, so a later visit can say what changed since.
import { heldUi, uiScale } from "./policy";
import { cleanSymbol } from "./sanitize";
import { DEFAULT_THRESHOLDS, type HoldingRow, type Portfolio, type WalletSnapshot } from "./types";
import { hiddenReason, isSpam, thinMarketReason } from "./spam";

export const WSOL = "So11111111111111111111111111111111111111112";
/** The page lists at most this many holdings; the rest are summed in "more". */
export const PORTFOLIO_ROWS = 25;
/** Holdings worth less than this are summed into "more", never listed. */
export const LIST_MIN_USD = 0.01;

const round2 = (n: number) => Math.round(n * 100) / 100;
const finite = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);
// Token names and symbols are written by strangers: the same cleaning as everywhere else before the page sees them.
const symbolOf = (s: string | undefined | null) => cleanSymbol(s) || null;
// Full names are left out: the page shows symbols, and a name is the longest stranger-written text a token carries.
const nameOf = (_s: string | undefined | null): string | null => null;

/** The Trade tab sells from the account behind maxSellRaw: its scale turns raw units into the amounts shown. */
function setScale(r: HoldingRow, a: WalletSnapshot["accounts"][number]) {
  const k = uiScale(a);
  if (k > 1) r.uiScale = k;
  else delete r.uiScale;
}

/**
 * SOL's 24-hour change: CoinGecko's main market data for the coin `solana` only (look.ts reads it with SOL's price).
 * Never the onchain price call's figure for wrapped SOL (`prices`), which can be some pool's own. A snapshot without
 * the figure (the call failed or had none, or one made before the field existed) gives null: unknown.
 */
export function solChange24h(s: Pick<WalletSnapshot, "solChange24hPct">): number | null {
  return finite(s.solChange24hPct) ? s.solChange24hPct : null;
}

/** Every holding with an amount, priced where CoinGecko could. Native SOL and wrapped SOL count as one SOL row. */
export function holdingRows(s: WalletSnapshot): HoldingRow[] {
  const rows = new Map<string, HoldingRow>();
  const price24 = (mint: string) => s.prices?.[mint];

  // SOL: the native balance plus any wrapped SOL accounts.
  const wrapped = s.accounts.filter((a) => a.isNative && a.owner === s.wallet).reduce((n, a) => n + heldUi(a), 0);
  const sol = s.solLamports / 1e9 + wrapped;
  if (sol > 0) {
    const priceUsd = s.solUsd ?? price24(WSOL)?.priceUsd ?? null;
    rows.set(WSOL, {
      mint: WSOL,
      symbol: "SOL",
      name: "Solana",
      amount: sol,
      priceUsd,
      valueUsd: finite(priceUsd) ? round2(sol * priceUsd) : null,
      change24hPct: solChange24h(s),
      avgBuyUsd: null,
      vsBuyPct: null,
      native: true,
    });
  }

  for (const a of s.accounts) {
    if (a.isNative || a.owner !== s.wallet) continue;
    const amount = heldUi(a);
    if (!(amount > 0)) continue;
    const m = s.markets[a.mint];
    const prior = rows.get(a.mint);
    if (prior) {
      prior.amount += amount;
      if (BigInt(a.amountRaw) > BigInt(prior.maxSellRaw ?? "0")) {
        prior.maxSellRaw = String(a.amountRaw);
        setScale(prior, a);
      }
      continue;
    }
    const priceUsd = m?.priceUsd ?? price24(a.mint)?.priceUsd ?? null;
    const avgBuy = s.pnl[a.mint]?.avgBuyUsd ?? null;
    rows.set(a.mint, {
      mint: a.mint,
      symbol: symbolOf(m?.symbol),
      name: nameOf(m?.name),
      amount,
      priceUsd,
      valueUsd: null,
      change24hPct: price24(a.mint)?.change24hPct ?? null,
      avgBuyUsd: finite(avgBuy) && avgBuy > 0 ? avgBuy : null,
      vsBuyPct: finite(priceUsd) && finite(avgBuy) && avgBuy > 0 ? round2((priceUsd / avgBuy - 1) * 100) : null,
      decimals: a.decimals,
      maxSellRaw: String(a.amountRaw),
      ...(m?.imageUrl ? { imageUrl: m.imageUrl } : {}),
      ...(finite(m?.reserveUsd) ? { reserveUsd: m.reserveUsd } : {}),
      ...(typeof m?.coinListed === "boolean" ? { coinListed: m.coinListed } : {}),
    });
    setScale(rows.get(a.mint)!, a);
  }
  for (const r of rows.values()) if (!r.native && finite(r.priceUsd)) r.valueUsd = round2(r.amount * r.priceUsd);
  return [...rows.values()];
}

/** The page's view of the wallet: priced holdings largest first, the total, and the 24-hour change of that total. */
export function buildPortfolio(s: WalletSnapshot): Portfolio {
  const rows = holdingRows(s);
  const all = rows.filter((r) => finite(r.valueUsd)).sort((a, b) => (b.valueUsd as number) - (a.valueUsd as number));
  // Tokens Chief does not count (a name that looks like spam, or a market with almost no money in it: core/spam.ts) leave
  // the total, its 24-hour change and the list; the page shows them apart, hidden.
  const hidden = all.filter((r) => hiddenReason(r) !== null);
  const priced = all.filter((r) => hiddenReason(r) === null);
  const listed = priced.filter((r) => (r.valueUsd as number) >= LIST_MIN_USD).slice(0, PORTFOLIO_ROWS);
  const rest = priced.filter((r) => !listed.includes(r));
  const total = priced.reduce((n, r) => n + (r.valueUsd as number), 0);

  // 24 hours ago, from each holding's own 24-hour change (holdings without one are left out of both sides).
  // The dollar change is each holding's own, summed before rounding: a holding without a change adds nothing to it.
  // Those without one are counted for the page's line only when worth at least the dust rule's $1 (dust changes nothing).
  let now = 0;
  let then = 0;
  let usd = 0;
  let noChange = 0;
  for (const r of priced) {
    if (!finite(r.change24hPct) || r.change24hPct <= -100) {
      if ((r.valueUsd as number) >= DEFAULT_THRESHOLDS.dustUsd) noChange++;
      continue;
    }
    now += r.valueUsd as number;
    then += (r.valueUsd as number) / (1 + r.change24hPct / 100);
    usd += (r.valueUsd as number) - (r.valueUsd as number) / (1 + r.change24hPct / 100);
  }
  // SOL's change comes from its own call (solChange24h), apart from the other holdings' batched one, so it can be
  // unknown while theirs are known. A day figure that silently left SOL out would be read as the whole wallet's (SOL is
  // usually most of it): with SOL priced and its change unknown, there is no day change. Other holdings without a
  // change are still left out of both sides, as before.
  const solUnknown = priced.some((r) => r.native && !finite(r.change24hPct));
  const known = then > 0 && !solUnknown;
  return {
    asOf: s.asOf,
    valueUsd: priced.length ? round2(total) : null,
    change24hPct: known ? round2((now / then - 1) * 100) : null,
    change24hUsd: known ? round2(usd) : null,
    noChange24h: noChange,
    holdings: listed,
    more: { count: rest.length, valueUsd: round2(rest.reduce((n, r) => n + (r.valueUsd as number), 0)) },
    unpriced: rows.filter((r) => !finite(r.valueUsd)).length,
    hidden,
    callIds: [...s.callIds.accounts, ...(s.callIds.sol ? [s.callIds.sol] : []), ...(s.callIds.solUsd ? [s.callIds.solUsd] : []), ...(s.priceCallIds ?? [])],
  };
}

/**
 * The holdings a snapshot prices by a market with almost no money in it, of tokens CoinGecko does not list as a coin
 * (core/spam.ts thinMarketReason), by mint. The page does not count them, and no card is raised on what they are
 * "worth": the exit and tokenized-stock cards skip them, and a standing order's wallet value and its wide scopes (any
 * token, a category) leave them out.
 */
export function thinMarketMints(s: WalletSnapshot): Set<string> {
  return new Set(holdingRows(s).filter((r) => thinMarketReason(r) !== null).map((r) => r.mint));
}

/**
 * What one run stores for later comparisons: the total and the larger holdings' amounts and prices. `hidden` lists the
 * stored rows' mints the total left out (core/spam.ts hiddenReason); absent in snapshots stored before Dec 12.
 */
export type StoredSnapshot = { at: string; valueUsd: number | null; rows: { mint: string; symbol: string | null; amount: number; priceUsd: number | null; valueUsd: number | null }[]; hidden?: string[] };

export const STORED_ROWS = 60;

export function toStored(p: Portfolio, all: HoldingRow[]): StoredSnapshot {
  const rows = all
    .filter((r) => finite(r.valueUsd))
    .sort((a, b) => (b.valueUsd as number) - (a.valueUsd as number))
    .slice(0, STORED_ROWS)
    .map((r) => ({ mint: r.mint, symbol: r.symbol, amount: r.amount, priceUsd: r.priceUsd, valueUsd: r.valueUsd }));
  const hidden = new Set((p.hidden ?? []).map((r) => r.mint));
  return { at: p.asOf, valueUsd: p.valueUsd, rows, hidden: rows.filter((r) => hidden.has(r.mint)).map((r) => r.mint) };
}

/**
 * A stored snapshot's total, counted the way the wallet is counted now: a holding Chief has stopped counting since then
 * (Dec 12: a token priced by a market with $2.48 in it, "worth" $11,448) comes off the earlier total, and one it counts
 * again goes back on. So "since you last looked" and the check-in line compare the same holdings, and a change in what
 * Chief counts never reads as an $11,000 loss or gain. A snapshot stored before `hidden` existed is taken to have left
 * out the spam by name among its rows (the rule since Dec 5; before that spam was counted, and for those few older
 * snapshots spam is not adjusted, as before). Null when the stored total is unknown.
 */
export function comparableThenUsd(then: StoredSnapshot, now: Pick<Portfolio, "hidden">): number | null {
  if (!finite(then.valueUsd)) return null;
  const nowHidden = new Set((now.hidden ?? []).map((r) => r.mint));
  const thenHidden = new Set(then.hidden ?? then.rows.filter((r) => isSpam(r)).map((r) => r.mint));
  let v = then.valueUsd;
  for (const r of then.rows) {
    if (!finite(r.valueUsd)) continue;
    if (!thenHidden.has(r.mint) && nowHidden.has(r.mint)) v -= r.valueUsd;
    else if (thenHidden.has(r.mint) && !nowHidden.has(r.mint)) v += r.valueUsd;
  }
  return round2(v);
}
