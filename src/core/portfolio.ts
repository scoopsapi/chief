// What the wallet holds and what it is worth, from one run's snapshot: the rows the page lists, the total, and the
// 24-hour change. Also the compact record each run stores, so a later visit can say what changed since.
import { heldUi, uiScale } from "./policy";
import { cleanSymbol } from "./sanitize";
import type { HoldingRow, Portfolio, WalletSnapshot } from "./types";
import { isSpam } from "./spam";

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
  // Tokens that look like spam leave the total, its 24-hour change and the list; the page shows them apart, hidden.
  const hidden = all.filter((r) => isSpam(r));
  const priced = all.filter((r) => !isSpam(r));
  const listed = priced.filter((r) => (r.valueUsd as number) >= LIST_MIN_USD).slice(0, PORTFOLIO_ROWS);
  const rest = priced.filter((r) => !listed.includes(r));
  const total = priced.reduce((n, r) => n + (r.valueUsd as number), 0);

  // 24 hours ago, from each holding's own 24-hour change (holdings without one are left out of both sides).
  let now = 0;
  let then = 0;
  for (const r of priced) {
    if (!finite(r.change24hPct) || r.change24hPct <= -100) continue;
    now += r.valueUsd as number;
    then += (r.valueUsd as number) / (1 + r.change24hPct / 100);
  }
  // SOL's change comes from its own call (solChange24h), apart from the other holdings' batched one, so it can be
  // unknown while theirs are known. A day figure that silently left SOL out would be read as the whole wallet's (SOL is
  // usually most of it): with SOL priced and its change unknown, there is no day change. Other holdings without a
  // change are still left out of both sides, as before.
  const solUnknown = priced.some((r) => r.native && !finite(r.change24hPct));
  return {
    asOf: s.asOf,
    valueUsd: priced.length ? round2(total) : null,
    change24hPct: then > 0 && !solUnknown ? round2((now / then - 1) * 100) : null,
    holdings: listed,
    more: { count: rest.length, valueUsd: round2(rest.reduce((n, r) => n + (r.valueUsd as number), 0)) },
    unpriced: rows.filter((r) => !finite(r.valueUsd)).length,
    hidden,
    callIds: [...s.callIds.accounts, ...(s.callIds.sol ? [s.callIds.sol] : []), ...(s.callIds.solUsd ? [s.callIds.solUsd] : []), ...(s.priceCallIds ?? [])],
  };
}

/** What one run stores for later comparisons: the total and the larger holdings' amounts and prices. */
export type StoredSnapshot = { at: string; valueUsd: number | null; rows: { mint: string; symbol: string | null; amount: number; priceUsd: number | null; valueUsd: number | null }[] };

export const STORED_ROWS = 60;

export function toStored(p: Portfolio, all: HoldingRow[]): StoredSnapshot {
  const rows = all
    .filter((r) => finite(r.valueUsd))
    .sort((a, b) => (b.valueUsd as number) - (a.valueUsd as number))
    .slice(0, STORED_ROWS)
    .map((r) => ({ mint: r.mint, symbol: r.symbol, amount: r.amount, priceUsd: r.priceUsd, valueUsd: r.valueUsd }));
  return { at: p.asOf, valueUsd: p.valueUsd, rows };
}
