// "Your trading": what a wallet's own trades say about its habits (for its owner, or read-only on an example wallet,
// worded "this wallet": asThisWallet). Code reads CoinGecko's wallet trades (the last 30 days) and wallet profit and
// loss (all time) and finds a few patterns, each with a minimum sample below which it says nothing. Every number here
// is code's; Claude only words the findings (see yourTrading.ts). A pattern may carry one suggested standing order from
// our fixed rule set, which the owner can switch on (never on an example). Nothing here ever trades.
//
// How trades are read: one swap routed through several pools comes back as several legs with the same transaction
// hash, so legs are grouped by hash and netted per token (a token that only passes through the route nets to about
// zero). SOL, wrapped SOL and the dollar stablecoins are the quote side, never "the token". Buys and sales of each token
// are matched first in, first out, which gives hold times and each sale's result. SOL's own price over the same days
// is read from the trades too, so a falling market is never counted as the trader's fault.
import { WSOL_MINT, type PnlEntry, type TokenPrice, type TradeLeg } from "./cg";
import { fill } from "./decide";
import { formatUsd } from "./detectors/format";
import { understoodText } from "./orders";
import { cleanText } from "./sanitize";
import type { Fact, OrderRule, TradingAnalysis, TradingFinding } from "./types";

// ------------------------------------------------------------------------------------------- our rules

/** The window read: the last this many days (the endpoint allows at most 30)... */
export const TRADES_WINDOW_DAYS = 30;
/** ...at most this many pages of 300 trades (1 credit each). A busier wallet is read back only as far as that reaches. */
export const TRADES_MAX_PAGES = 5;
/** More transactions a day than this, on average over what was read, and the wallet trades like a bot: no habits read. */
export const BOT_TRADES_PER_DAY = 200;
/** Fewer transactions in the window than this (and too few tokens with results all time) is "not enough trades yet". */
export const MIN_TRADES = 10;
/** A token's net amount in one transaction smaller than this share of what moved through it is a route hop, not a trade. */
export const ROUTE_HOP_SHARE = 0.005;
/** A result (win or loss) smaller than this is noise, and so is a sale smaller than MIN_SALE_USD. */
export const MIN_RESULT_USD = 1;
export const MIN_SALE_USD = 5;
/** A sale counts toward hold times and results only when at least this share of it matches buys seen in the window. */
export const MIN_MATCHED_SHARE = 0.5;

/** Win rate (all time, CoinGecko's profit and loss): at least this many tokens sold with a result. */
export const MIN_CLOSED_TOKENS = 5;
/** When losses outweigh wins, the suggested drawdown order sits at your median winning sale's gain, within these bounds. */
export const DRAWDOWN_ORDER_MIN_PCT = 10;
export const DRAWDOWN_ORDER_MAX_PCT = 60;
export const DRAWDOWN_ORDER_DEFAULT_PCT = 30;

/** Holding losers longer: at least this many winning and this many losing sales in the window... */
export const MIN_SALES_EACH_SIDE = 3;
/** ...and losers held at least this many times as long as winners (medians). */
export const HOLD_RATIO = 1.5;
/** The suggested drawdown order for it: this share of your median losing sale's drop (a card before it gets that far). */
export const HOLD_ORDER_SHARE = 0.5;

/** Selling too early: at least this many tokens sold in the window with a price now... */
export const SOLD_EARLY_MIN_SOLD = 5;
/** ...a token counts when it now trades at least this much above your average sale price, beyond SOL's own rise since... */
export const SOLD_EARLY_RISE_PCT = 50;
/** ...and the pattern shows when at least this share of the tokens sold (and at least two) did. */
export const SOLD_EARLY_MIN_SHARE = 0.25;
/** The suggested order: a card when anything is up this much from what you paid. */
export const GAIN_ORDER_PCT = 100;

/** Buying again soon after a losing sale: a buy of the same token within this many hours of selling it at a loss... */
export const REBUY_HOURS = 24;
/** ...at least this many losing sales seen, and at least this many followed by a buy back. */
export const REBUY_MIN_LOSING_SALES = 4;
export const REBUY_MIN_EVENTS = 2;

/** Adding to a position that kept falling: a buy at least this many points further below your oldest open buy than SOL fell... */
export const ADD_DOWN_PCT = 20;
/** ...that is still below the price you added at; shown when it happened in at least AVG_DOWN_MIN_TOKENS tokens of at least AVG_DOWN_MIN_TOKENS_BOUGHT bought. */
export const AVG_DOWN_MIN_TOKENS = 2;
export const AVG_DOWN_MIN_TOKENS_BOUGHT = 5;

/** Concentration: at least this many buys in the window, and one token taking more than this share of what you spent (as printed). */
export const CONCENTRATION_MIN_BUYS = 5;
export const CONCENTRATION_SHARE_PCT = 50;
/** The suggested order: a card when any single token grows past this share of the wallet. */
export const CONCENTRATION_ORDER_PCT = 30;

/* No market note inside a finding: SOL's move over the whole window says nothing about when a finding's positions were
 * held, so a sentence tying them could be false. The panel's first line says how SOL moved over the window. */

/** The quote side of a trade, never "the token": SOL (native and wrapped) and the dollar stablecoins USDC and USDT. */
export const QUOTE_MINTS = new Set([WSOL_MINT, "11111111111111111111111111111111", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);

/**
 * Dollar stablecoins, by mint (each checked in CoinGecko's profit and loss on Dec 12): USDC, USDT, PYUSD, USDS, USDG,
 * USD1, CASH, hyUSD. A "win" on one is a dollar coming back as a dollar, so the all-time win rate leaves them out, and so
 * does a symbol on this list on any other mint.
 */
export const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH",
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB",
  "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH",
  "5YMkXAYccHSGnHn9nob9xEvv6Pvka9DZWH7nTbotTu9E",
]);
export const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDS", "USDG", "USD1", "CASH", "HYUSD", "USDE", "FDUSD", "DAI", "EURC"]);
export const isStable = (t: { mint: string; symbol?: string | null }) => STABLE_MINTS.has(t.mint) || STABLE_SYMBOLS.has((t.symbol ?? "").toUpperCase());

/** A sale may exceed the amount bought by this share before it counts as selling tokens that came in another way (rounding). */
export const SOLD_OVER_BOUGHT_SLACK = 0.01;

/**
 * The tokens the all-time win rate counts: bought and then sold, with a result of at least MIN_RESULT_USD. Left out:
 * SOL and the stablecoins; a token never bought (CoinGecko counts every dollar of selling a token that was received, an
 * airdrop or a transfer, as profit: on Dec 12 one wallet read "all 13 tokens came out ahead, +$22,998" when $20,367 of
 * it was sales of 11 tokens with $0 bought); and a token sold in a larger amount than was bought, when both amounts are
 * known (part of what was sold came in another way, so its "profit" is not a trade's).
 */
export function boughtAndSold(pnl: readonly PnlEntry[]): PnlEntry[] {
  return pnl.filter((t) => {
    if (QUOTE_MINTS.has(t.mint) || isStable(t)) return false;
    if (!(t.sells > 0) || t.realizedUsd === null || Math.abs(t.realizedUsd) < MIN_RESULT_USD) return false;
    if (!(t.buys > 0) || (t.boughtUsd !== null && !(t.boughtUsd > 0))) return false;
    const b = t.boughtAmount ?? null;
    const sold = t.soldAmount ?? null;
    if (b !== null && sold !== null && (!(b > 0) || sold > b * (1 + SOLD_OVER_BOUGHT_SLACK))) return false;
    return true;
  });
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ------------------------------------------------------------------------------------------- trades, grouped

/** One token's net movement in one transaction (positive: it came into the wallet). */
export type Flow = { mint: string; net: number; gross: number; priceUsd: number | null };
export type Trade = { tx: string; at: number; flows: Flow[]; solUsd: number | null };
/** A buy or a sale of one token (never a quote token), at the transaction's price for it. */
export type TradeEvent = { tx: string; at: number; mint: string; side: "buy" | "sell"; amount: number; priceUsd: number | null; usd: number | null; solUsd: number | null };

/** Groups the legs of each transaction into one trade with each token's net amount, oldest trade first. */
export function groupTrades(legs: readonly TradeLeg[]): Trade[] {
  const byTx = new Map<string, { at: number; m: Map<string, { net: number; gross: number; pSum: number; pAmt: number }> }>();
  for (const l of legs) {
    let t = byTx.get(l.tx);
    if (!t) byTx.set(l.tx, (t = { at: l.at, m: new Map() }));
    t.at = Math.min(t.at, l.at);
    const add = (mint: string, signed: number, price: number | null) => {
      const f = t!.m.get(mint) ?? { net: 0, gross: 0, pSum: 0, pAmt: 0 };
      f.net += signed;
      f.gross += Math.abs(signed);
      if (price !== null && price > 0) {
        f.pSum += price * Math.abs(signed);
        f.pAmt += Math.abs(signed);
      }
      t!.m.set(mint, f);
    };
    add(l.from, -l.fromAmount, l.fromPriceUsd);
    add(l.to, l.toAmount, l.toPriceUsd);
  }
  const out: Trade[] = [];
  for (const [tx, t] of byTx) {
    const flows = [...t.m].map(([mint, f]) => ({ mint, net: f.net, gross: f.gross, priceUsd: f.pAmt > 0 ? f.pSum / f.pAmt : null }));
    out.push({ tx, at: t.at, flows, solUsd: flows.find((f) => f.mint === WSOL_MINT)?.priceUsd ?? null });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The buys and sales of tokens in the grouped trades, oldest first. Quote tokens and route hops are left out. */
export function tradeEvents(trades: readonly Trade[]): TradeEvent[] {
  const out: TradeEvent[] = [];
  // A trade without a SOL leg borrows SOL's price from the nearest trade that has one.
  const solAt = solPriceLookup(trades);
  for (const t of trades) {
    for (const f of t.flows) {
      if (QUOTE_MINTS.has(f.mint) || Math.abs(f.net) <= ROUTE_HOP_SHARE * f.gross) continue;
      const amount = Math.abs(f.net);
      out.push({ tx: t.tx, at: t.at, mint: f.mint, side: f.net > 0 ? "buy" : "sell", amount, priceUsd: f.priceUsd, usd: f.priceUsd !== null ? amount * f.priceUsd : null, solUsd: t.solUsd ?? solAt(t.at) });
    }
  }
  return out;
}

function solPriceLookup(trades: readonly Trade[]): (at: number) => number | null {
  const points = trades.filter((t) => t.solUsd !== null).map((t) => [t.at, t.solUsd as number] as const);
  return (at) => {
    let best: number | null = null;
    let gap = Infinity;
    for (const [t, p] of points) {
      const d = Math.abs(t - at);
      if (d < gap) [gap, best] = [d, p];
    }
    return best;
  };
}

/** A sale matched against earlier buys (first in, first out): its result and how long the matched part was held. */
export type Sale = { mint: string; at: number; priceUsd: number; usd: number; cost: number; pnlUsd: number; pnlPct: number; holdMs: number };
/** A buy into a position already open at a higher price: dropPct below the oldest open buy, beyond what SOL did. */
export type Add = { mint: string; at: number; priceUsd: number; usd: number; refPriceUsd: number; dropPct: number };

/** Walks the events in time order, keeping open buys per token, and returns the matched sales and the adds on the way down. */
export function matchLots(events: readonly TradeEvent[]): { sales: Sale[]; adds: Add[] } {
  const lots = new Map<string, { amount: number; price: number; at: number; solUsd: number | null }[]>();
  const sales: Sale[] = [];
  const adds: Add[] = [];
  for (const e of events) {
    if (e.priceUsd === null) continue; // no price, no cost: such a trade can't be judged
    const open = lots.get(e.mint) ?? [];
    lots.set(e.mint, open);
    if (e.side === "buy") {
      const ref = open[0];
      if (ref) {
        const drop = (1 - e.priceUsd / ref.price) * 100;
        const solDrop = ref.solUsd && e.solUsd ? (1 - e.solUsd / ref.solUsd) * 100 : 0;
        if (drop - Math.max(0, solDrop) >= ADD_DOWN_PCT) adds.push({ mint: e.mint, at: e.at, priceUsd: e.priceUsd, usd: e.usd ?? 0, refPriceUsd: ref.price, dropPct: drop });
      }
      open.push({ amount: e.amount, price: e.priceUsd, at: e.at, solUsd: e.solUsd });
      continue;
    }
    let left = e.amount;
    let matched = 0;
    let cost = 0;
    let held = 0;
    while (left > e.amount * 1e-9 && open.length) {
      const lot = open[0];
      const take = Math.min(lot.amount, left);
      matched += take;
      cost += take * lot.price;
      held += take * (e.at - lot.at);
      lot.amount -= take;
      left -= take;
      if (lot.amount <= take * 1e-9) open.shift();
    }
    if (matched < e.amount * MIN_MATCHED_SHARE || cost <= 0) continue;
    const usd = matched * e.priceUsd;
    if (usd < MIN_SALE_USD) continue;
    sales.push({ mint: e.mint, at: e.at, priceUsd: e.priceUsd, usd, cost, pnlUsd: usd - cost, pnlPct: (usd / cost - 1) * 100, holdMs: held / matched });
  }
  return { sales, adds };
}

// ------------------------------------------------------------------------------------------- reading the window

export type Prepared = {
  trades: Trade[];
  events: TradeEvent[];
  sales: Sale[];
  adds: Add[];
  window: NonNullable<TradingAnalysis["window"]>;
  tradesPerDay: number;
  bot: boolean;
  /** The tokens whose price now the patterns need (sold, or added to on the way down), plus SOL: at most 100, one call. */
  mintsToPrice: string[];
};

/**
 * The trades read, grouped and matched. When every page was read the window is the full TRADES_WINDOW_DAYS, shown as
 * that (the read starts at midnight UTC, so the real span is 30 days plus today so far, and would read "31 days" each
 * afternoon); otherwise it reaches back only to the oldest trade read. The daily rate is always measured over the real
 * span, so a busy wallet is never made to look busier than it is.
 */
export function prepare(legs: readonly TradeLeg[], o: { complete: boolean; from: Date; now: Date }): Prepared {
  const trades = groupTrades(legs);
  const events = tradeEvents(trades);
  const { sales, adds } = matchLots(events);
  const start = o.complete || !trades.length ? o.from.getTime() : trades[0].at;
  const days = Math.max(HOUR, o.now.getTime() - start) / DAY;
  const tradesPerDay = trades.length / days;
  const sold = new Map<string, number>();
  for (const e of events) if (e.side === "sell" || adds.some((a) => a.mint === e.mint)) sold.set(e.mint, (sold.get(e.mint) ?? 0) + (e.usd ?? 0));
  const mintsToPrice = [WSOL_MINT, ...[...sold].sort((a, b) => b[1] - a[1]).map(([m]) => m)].slice(0, 100);
  return {
    trades,
    events,
    sales,
    adds,
    window: { from: new Date(start).toISOString(), to: o.now.toISOString(), days: o.complete ? TRADES_WINDOW_DAYS : Math.round(days * 10) / 10, complete: o.complete },
    tradesPerDay,
    bot: tradesPerDay > BOT_TRADES_PER_DAY,
    mintsToPrice,
  };
}

// ------------------------------------------------------------------------------------------- patterns

/** A finding before its fact ids are numbered: facts keyed a, b, c..., and a template line citing them as {a}. */
export type Draft = { id: TradingFinding["id"]; facts: (Omit<Fact, "id" | "asOf"> & { key: string })[]; template: string; rule?: OrderRule; text?: string };

/** Who reads the findings: the wallet's owner ("you"), or someone looking at an example wallet ("this wallet"). */
export type Viewer = "owner" | "other";

export type PatternInput = {
  prepared: Prepared;
  viewer?: Viewer; // "owner" when left out
  pnl: PnlEntry[] | null;
  prices: Record<string, TokenPrice>;
  symbols: Record<string, string>; // by mint, from CoinGecko's profit and loss (cleaned here before use)
  calls: { pnl: string | null; trades: string[]; prices: string[] };
  sol: TradingAnalysis["sol"];
};

const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round5 = (n: number) => Math.round(n / 5) * 5;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const pctText = (n: number) => `${Math.round(n) < 0 ? "−" : ""}${Math.abs(Math.round(n))}%`;
const signedPct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(Math.round(n))}%`;
/** "+$98.00", "−$220.00"; a sum that rounds to nothing has no sign ("under $0.01", "$0.00"). */
const signedUsd = (n: number) => (Math.abs(n) < 0.01 ? formatUsd(Math.abs(n)) : `${n > 0 ? "+" : "−"}${formatUsd(Math.abs(n))}`);
const countText = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "40 minutes", "5 hours", "2.5 days". */
export function durationText(ms: number): string {
  if (ms < HOUR) return countText(Math.max(1, Math.round(ms / 60_000)), "minute");
  if (ms < 2 * DAY) {
    const h = Math.round((ms / HOUR) * 10) / 10;
    return `${h >= 10 ? Math.round(h) : h} ${h === 1 ? "hour" : "hours"}`;
  }
  const d = Math.round((ms / DAY) * 10) / 10;
  return `${d} days`;
}

const shortMint = (m: string) => `${m.slice(0, 4)}…${m.slice(-4)}`;
const symbolOf = (input: PatternInput, mint: string) => cleanText(input.symbols[mint] ?? "", 16) || shortMint(mint);


/** Win rate and average win against average loss, all time, from CoinGecko's profit and loss: tokens bought and then sold only (boughtAndSold). */
export function winRate(input: PatternInput): Draft | null {
  if (!input.pnl || !input.calls.pnl) return null;
  const closed = boughtAndSold(input.pnl);
  if (closed.length < MIN_CLOSED_TOKENS) return null;
  const wins = closed.filter((t) => (t.realizedUsd as number) > 0);
  const losses = closed.filter((t) => (t.realizedUsd as number) < 0);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const avgWin = avg(wins.map((t) => t.realizedUsd as number));
  const avgLoss = avg(losses.map((t) => -(t.realizedUsd as number)));
  const rate = (wins.length / closed.length) * 100;
  const net = closed.reduce((s, t) => s + (t.realizedUsd as number), 0);
  const c = [input.calls.pnl];
  const d: Draft = {
    id: "win_rate",
    facts: [
      { key: "a", label: `tokens you came out ahead on, out of the ones you bought and then sold with a result of at least ${formatUsd(MIN_RESULT_USD)}, all time (CoinGecko's profit and loss; stablecoins and tokens you received without buying left out)`, value: wins.length, unit: "count", display: String(wins.length), callIds: c },
      { key: "b", label: `all the tokens you bought and then sold with a result of at least ${formatUsd(MIN_RESULT_USD)}, all time`, value: closed.length, unit: "count", display: countText(closed.length, "token"), callIds: c },
      { key: "c", label: "your win rate across those tokens (our math)", value: rate, unit: "pct", display: pctText(rate), callIds: c, ours: true },
      // A side with none has no average to cite (never a "$0.00 average win"): its fact is left out.
      ...(wins.length ? [{ key: "d", label: "your average realized win per winning token", value: avgWin, unit: "usd" as const, display: formatUsd(avgWin), callIds: c, ours: true }] : []),
      ...(losses.length ? [{ key: "e", label: "your average realized loss per losing token", value: avgLoss, unit: "usd" as const, display: formatUsd(avgLoss), callIds: c, ours: true }] : []),
      { key: "f", label: "your net realized result across those tokens, all time (CoinGecko's profit and loss, our sum)", value: net, unit: "usd", display: signedUsd(net), callIds: c, ours: true },
    ],
    // No "$0.00 average win" when nothing came out ahead, and no "$0.00 average loss" when nothing lost.
    template: !wins.length
      ? "All time, none of the {b} you bought and sold came out ahead, for a net {f} ({e} average loss)."
      : !losses.length
        ? "All time, all {b} you bought and sold came out ahead, for a net {f} ({d} average win)."
        : "All time, you came out ahead on {a} of the {b} you bought and sold, for a net {f} ({d} average win, {e} average loss).",
  };
  // "Losses larger" only when the two averages differ as printed, so it is never said beside "$75.00 against $75.00".
  if (losses.length >= 2 && wins.length >= 1 && avgLoss > avgWin && formatUsd(avgLoss) !== formatUsd(avgWin)) {
    const winPcts = wins.map((t) => (t.avgSellUsd && t.avgBuyUsd ? (t.avgSellUsd / t.avgBuyUsd - 1) * 100 : NaN)).filter((x) => Number.isFinite(x) && x > 0);
    const pct = winPcts.length ? clamp(round5(median(winPcts)), DRAWDOWN_ORDER_MIN_PCT, DRAWDOWN_ORDER_MAX_PCT) : DRAWDOWN_ORDER_DEFAULT_PCT;
    d.rule = { type: "drawdown_from_cost", scope: { kind: "any_token" }, pct };
    d.text = `Tell me if anything falls ${pct}% below what I paid`;
    // Averages only: some single losses may be smaller than some single wins.
    d.template = "On average you lost more on a losing token than you made on a winner ({e} against {d}): all time, the {b} you bought and sold came to {f}, with {a} ahead.";
  }
  return d;
}

/** Holding losers longer than winners: median hold of losing sales against winning sales, in the window. */
export function holdLosers(input: PatternInput): Draft | null {
  const sales = input.prepared.sales.filter((s) => Math.abs(s.pnlUsd) >= MIN_RESULT_USD);
  const won = sales.filter((s) => s.pnlUsd > 0);
  const lost = sales.filter((s) => s.pnlUsd < 0);
  if (won.length < MIN_SALES_EACH_SIDE || lost.length < MIN_SALES_EACH_SIDE) return null;
  const holdWin = median(won.map((s) => s.holdMs));
  const holdLoss = median(lost.map((s) => s.holdMs));
  if (holdLoss < HOLD_RATIO * Math.max(holdWin, 60_000)) return null;
  const c = input.calls.trades;
  const lostUsd = lost.reduce((s, x) => s - x.pnlUsd, 0);
  const lossPct = median(lost.map((s) => -s.pnlPct));
  const pct = clamp(round5(lossPct * HOLD_ORDER_SHARE), DRAWDOWN_ORDER_MIN_PCT, DRAWDOWN_ORDER_MAX_PCT);
  return {
    id: "hold_losers",
    facts: [
      { key: "a", label: "how long you typically held a token you then sold at a loss (median, first in first out)", value: holdLoss, unit: "text", display: durationText(holdLoss), callIds: c, ours: true },
      { key: "b", label: "how long you typically held a token you then sold at a profit (median)", value: holdWin, unit: "text", display: durationText(holdWin), callIds: c, ours: true },
      { key: "c", label: "losing sales in these days", value: lost.length, unit: "count", display: countText(lost.length, "losing sale"), callIds: c, ours: true },
      { key: "d", label: "winning sales in these days", value: won.length, unit: "count", display: countText(won.length, "winning sale"), callIds: c, ours: true },
      { key: "e", label: "your typical drop on a losing sale (median, from your buy price)", value: lossPct, unit: "pct", display: pctText(lossPct), callIds: c, ours: true },
      { key: "f", label: "what those losing sales lost in all, against what you paid (first in first out, our sum)", value: lostUsd, unit: "usd", display: formatUsd(lostUsd), callIds: c, ours: true },
    ],
    template: "You held losing tokens longer than winning ones: typically {a} before selling at a loss, {b} at a profit. Those {c} lost {f}.",
    rule: { type: "drawdown_from_cost", scope: { kind: "any_token" }, pct },
    text: `Tell me if anything falls ${pct}% below what I paid`,
  };
}

/** Selling too early: tokens sold in the window now well above the average sale price, beyond SOL's own rise since. */
export function soldEarly(input: PatternInput): Draft | null {
  const solNow = input.prices[WSOL_MINT]?.priceUsd ?? null;
  const byMint = new Map<string, { amount: number; usd: number; solWeighted: number; solUsd: number }>();
  for (const e of input.prepared.events) {
    if (e.side !== "sell" || e.usd === null || e.usd < MIN_SALE_USD) continue;
    const s = byMint.get(e.mint) ?? { amount: 0, usd: 0, solWeighted: 0, solUsd: 0 };
    s.amount += e.amount;
    s.usd += e.usd;
    if (e.solUsd) {
      s.solWeighted += e.solUsd * e.usd;
      s.solUsd += e.usd;
    }
    byMint.set(e.mint, s);
  }
  const priced = [...byMint].filter(([m]) => (input.prices[m]?.priceUsd ?? 0) > 0);
  if (priced.length < SOLD_EARLY_MIN_SOLD) return null;
  const early: { mint: string; rise: number; missed: number }[] = [];
  for (const [mint, s] of priced) {
    const sale = s.usd / s.amount;
    const rise = ((input.prices[mint].priceUsd as number) / sale - 1) * 100;
    const solAtSale = s.solUsd > 0 ? s.solWeighted / s.solUsd : null;
    const solMove = solNow && solAtSale ? (solNow / solAtSale - 1) * 100 : 0;
    if (rise - Math.max(0, solMove) >= SOLD_EARLY_RISE_PCT) early.push({ mint, rise, missed: s.amount * (input.prices[mint].priceUsd as number) - s.usd });
  }
  if (early.length < 2 || early.length < SOLD_EARLY_MIN_SHARE * priced.length) return null;
  early.sort((a, b) => b.rise - a.rise);
  const c = [...input.calls.trades, ...input.calls.prices];
  const top = early[0];
  const missed = early.reduce((s, e) => s + e.missed, 0);
  return {
    id: "sold_early",
    facts: [
      { key: "a", label: `tokens you sold in these days that now trade at least ${SOLD_EARLY_RISE_PCT}% above your average sale price, beyond SOL's own rise (our rule)`, value: early.length, unit: "count", display: String(early.length), callIds: c, ours: true },
      { key: "b", label: "tokens you sold in these days that CoinGecko prices now", value: priced.length, unit: "count", display: countText(priced.length, "token"), callIds: c },
      { key: "c", label: "how far above your sale price they trade now (median)", value: median(early.map((e) => e.rise)), unit: "pct", display: signedPct(median(early.map((e) => e.rise))), callIds: c, ours: true },
      { key: "d", label: "the one that rose most since you sold (its symbol, quoted data)", value: symbolOf(input, top.mint), unit: "text", display: symbolOf(input, top.mint), callIds: c },
      { key: "e", label: "how far above your sale price that one trades now", value: top.rise, unit: "pct", display: signedPct(top.rise), callIds: c, ours: true },
      { key: "f", label: "what the amounts you sold of those tokens would be worth now, above what you sold them for (CoinGecko price now, our sum)", value: missed, unit: "usd", display: formatUsd(missed), callIds: c, ours: true },
    ],
    template: "You sold tokens that kept rising: {a} of the {b} you sold trade well above your sale price now, and what you sold of them would be worth {f} more today.",
    rule: { type: "gain_from_cost", scope: { kind: "any_token" }, pct: GAIN_ORDER_PCT },
    text: `Tell me when anything is up ${GAIN_ORDER_PCT}% from what I paid`,
  };
}

/** Buying the same token again soon after selling it at a loss. */
export function rebuyAfterLoss(input: PatternInput): Draft | null {
  const losing = input.prepared.sales.filter((s) => s.pnlUsd <= -MIN_RESULT_USD);
  if (losing.length < REBUY_MIN_LOSING_SALES) return null;
  const buys = input.prepared.events.filter((e) => e.side === "buy");
  const again = losing.filter((s) => buys.some((b) => b.mint === s.mint && b.at > s.at && b.at - s.at <= REBUY_HOURS * HOUR));
  if (again.length < REBUY_MIN_EVENTS) return null;
  // What went back in: every buy of the same token within the day after each such sale, each buy counted once even
  // where two sales' days overlap. Said only when every one of those buys has a price: a sum missing some would be
  // stated as the whole.
  const used = new Set<TradeEvent>();
  for (const s of again) for (const b of buys) if (b.mint === s.mint && b.at > s.at && b.at - s.at <= REBUY_HOURS * HOUR) used.add(b);
  const summed = [...used].every((b) => b.usd !== null) ? [...used].reduce((t, b) => t + (b.usd as number), 0) : 0;
  const backIn = summed >= 0.01 ? summed : 0; // a figure only from one cent as printed, never "under $0.01 in all"
  const c = input.calls.trades;
  return {
    id: "rebuy_after_loss",
    facts: [
      { key: "a", label: `losing sales followed by a buy of the same token within ${REBUY_HOURS} hours (our rule)`, value: again.length, unit: "count", display: String(again.length), callIds: c, ours: true },
      { key: "b", label: "losing sales in these days", value: losing.length, unit: "count", display: countText(losing.length, "losing sale"), callIds: c, ours: true },
      { key: "c", label: "the time our rule looks at after a losing sale", value: REBUY_HOURS, unit: "text", display: `${REBUY_HOURS} hours`, callIds: [], ours: true },
      ...(backIn > 0 ? [{ key: "f", label: "what went back into those tokens: every buy of each within the day after such a sale (our sum)", value: backIn, unit: "usd" as const, display: formatUsd(backIn), callIds: c, ours: true }] : []),
    ],
    template: `You bought tokens back soon after selling them at a loss: {a} of your {b} were followed by buys of the same token within a day${backIn > 0 ? ", {f} in all" : ""}.`,
  };
}

/** Adding to positions that kept falling: buys well below your oldest open buy, still under water now. */
export function addedToFallers(input: PatternInput): Draft | null {
  const bought = new Set(input.prepared.events.filter((e) => e.side === "buy").map((e) => e.mint));
  if (bought.size < AVG_DOWN_MIN_TOKENS_BOUGHT) return null;
  const kept = input.prepared.adds.filter((a) => {
    const now = input.prices[a.mint]?.priceUsd ?? null;
    return now !== null && now > 0 && now < a.priceUsd;
  });
  const tokens = [...new Set(kept.map((a) => a.mint))];
  if (tokens.length < AVG_DOWN_MIN_TOKENS) return null;
  const c = [...input.calls.trades, ...input.calls.prices];
  const drop = median(kept.map((a) => a.dropPct));
  const since = median(kept.map((a) => ((input.prices[a.mint].priceUsd as number) / a.priceUsd - 1) * 100));
  const usd = kept.reduce((s, a) => s + a.usd, 0);
  // What those added buys are worth now: each add's amount (what it cost over its price) at CoinGecko's price now.
  const worth = kept.reduce((s, a) => s + (a.usd / a.priceUsd) * (input.prices[a.mint].priceUsd as number), 0);
  const pct = clamp(round5(drop), DRAWDOWN_ORDER_MIN_PCT, DRAWDOWN_ORDER_MAX_PCT);
  return {
    id: "added_to_fallers",
    facts: [
      { key: "a", label: `tokens you bought more of after they fell at least ${ADD_DOWN_PCT} points more than SOL below your earlier buy, and that kept falling (our rule)`, value: tokens.length, unit: "count", display: countText(tokens.length, "token"), callIds: c, ours: true },
      { key: "b", label: "how far below your earlier buy you added (median)", value: drop, unit: "pct", display: pctText(drop), callIds: c, ours: true },
      { key: "c", label: "what those added buys came to", value: usd, unit: "usd", display: formatUsd(usd), callIds: c, ours: true },
      { key: "d", label: "how those added buys have moved since (median, CoinGecko price now)", value: since, unit: "pct", display: signedPct(since), callIds: c, ours: true },
      { key: "g", label: "what you bought in those adds is worth at today's prices, held or not (CoinGecko price now, our sum)", value: worth, unit: "usd", display: formatUsd(worth), callIds: c, ours: true },
    ],
    template: "You added to tokens that kept falling: in {a}, you put in {c} after a big drop from your earlier buy, and what you bought then is worth {g} at today's prices.",
    rule: { type: "drawdown_from_cost", scope: { kind: "any_token" }, pct },
    text: `Tell me if anything falls ${pct}% below what I paid`,
  };
}

/** Concentration: one token taking most of what you spent on buys in the window. */
export function concentration(input: PatternInput): Draft | null {
  const buys = input.prepared.events.filter((e) => e.side === "buy" && e.usd !== null && e.usd > 0);
  if (buys.length < CONCENTRATION_MIN_BUYS) return null;
  const by = new Map<string, number>();
  for (const b of buys) by.set(b.mint, (by.get(b.mint) ?? 0) + (b.usd as number));
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  const [mint, usd] = [...by].sort((a, b) => b[1] - a[1])[0];
  const share = (usd / total) * 100;
  if (Math.round(share) <= CONCENTRATION_SHARE_PCT) return null; // "most", so above half as printed: never beside "(50%)"
  const c = input.calls.trades;
  return {
    id: "concentration",
    facts: [
      { key: "a", label: "the token you spent most on in these days (its symbol, quoted data)", value: symbolOf(input, mint), unit: "text", display: symbolOf(input, mint), callIds: c },
      { key: "b", label: "its share of everything you spent on buys in these days", value: share, unit: "pct", display: pctText(share), callIds: c, ours: true },
      { key: "c", label: "what you spent on it", value: usd, unit: "usd", display: formatUsd(usd), callIds: c, ours: true },
      { key: "d", label: "what you spent on buys in all", value: total, unit: "usd", display: formatUsd(total), callIds: c, ours: true },
    ],
    template: "One token took most of what you spent on buys: {a}, {c} of {d} ({b}).",
    rule: { type: "max_share", scope: { kind: "any_token" }, maxPct: CONCENTRATION_ORDER_PCT },
    text: `Tell me if any single token grows past ${CONCENTRATION_ORDER_PCT}% of my wallet`,
  };
}

export const PATTERNS = [winRate, holdLosers, soldEarly, rebuyAfterLoss, addedToFallers, concentration] as const;

/** A suggestion's id names its finding and its exact rule, so the same suggestion keeps its id from day to day. */
export function suggestionId(finding: TradingFinding["id"], rule: OrderRule): string {
  const n = rule.type === "max_share" ? rule.maxPct : "pct" in rule ? rule.pct : rule.type === "min_sol" ? rule.sol : rule.usd;
  const scope = "scope" in rule ? rule.scope.kind : "none";
  return `${finding}.${rule.type}.${scope}.${n}`;
}

const cap = (s: string, like: string) => (like[0] === like[0]!.toUpperCase() ? s[0]!.toUpperCase() + s.slice(1) : s);

/**
 * Code's own line for someone who doesn't own the wallet: the first "you" becomes "this wallet" and later ones "it";
 * "your" and "yours" become "its", "yourself" "itself", keeping a capital at the start of a sentence. Every template is
 * written with "you" as the subject, so this reads naturally for all of them ("This wallet held losers for {a} ...
 * below its buy"); test/behavior.test.ts fires all six patterns and checks each.
 */
export function asThisWallet(line: string): string {
  let first = true;
  return line.replace(/\b(you|your|yours|yourself)\b/gi, (w) => {
    const low = w.toLowerCase();
    if (low === "you") {
      const out = first ? "this wallet" : "it";
      first = false;
      return cap(out, w);
    }
    return cap(low === "yourself" ? "itself" : "its", w);
  });
}
/** A fact's label read on its own: "you" is always "this wallet" there (no earlier mention for "it" to point to). */
export const labelForThisWallet = (label: string) =>
  label.replace(/\b(you|your|yours|yourself)\b/gi, (w) => {
    const low = w.toLowerCase();
    return cap(low === "you" ? "this wallet" : low === "yourself" ? "itself" : "this wallet's", w);
  });

/** A finding and its template line in numbered placeholders ({t3}), which the wording step checks Claude against. */
export type Numbered = { finding: TradingFinding; template: string };

/**
 * Every pattern, numbered: facts t1, t2... across all findings (each finding cites only its own), lines filled by code.
 * A suggestion whose rule type and scope an earlier finding already suggested is left off.
 */
export function findPatterns(input: PatternInput, asOf: string): Numbered[] {
  const out: Numbered[] = [];
  const seen = new Set<string>();
  const other = input.viewer === "other";
  let n = 0;
  for (const p of PATTERNS) {
    const found = p(input);
    if (!found) continue;
    // Someone else's wallet (an example): "this wallet" in code's line and labels, and no suggestion (read-only).
    const d: Draft = other ? { ...found, template: asThisWallet(found.template), facts: found.facts.map((f) => ({ ...f, label: labelForThisWallet(f.label) })), rule: undefined, text: undefined } : found;
    const ids: Record<string, string> = {};
    const facts: Fact[] = d.facts.map(({ key, ...f }) => {
      ids[key] = `t${++n}`;
      return { ...f, id: ids[key], asOf };
    });
    const finding: TradingFinding = { id: d.id, line: fill(d.template, Object.fromEntries(d.facts.map((f) => [f.key, f.display]))), facts };
    if (d.rule && d.text) {
      const key = `${d.rule.type}.${"scope" in d.rule ? d.rule.scope.kind : ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        finding.suggestion = { id: suggestionId(d.id, d.rule), text: d.text, understood: understoodText(d.rule), rule: d.rule };
      }
    }
    out.push({ finding, template: d.template.replace(/\{([a-z])\}/g, (_m, k: string) => `{${ids[k]}}`) });
  }
  return out;
}

/** SOL at the start of the window (the oldest trade with a SOL price) against SOL now. */
export function solOverWindow(prepared: Prepared, prices: Record<string, TokenPrice>): TradingAnalysis["sol"] {
  const from = prepared.trades.find((t) => t.solUsd !== null)?.solUsd ?? null;
  const to = prices[WSOL_MINT]?.priceUsd ?? [...prepared.trades].reverse().find((t) => t.solUsd !== null)?.solUsd ?? null;
  if (!from || !to) return null;
  return { fromUsd: from, toUsd: to, changePct: (to / from - 1) * 100 };
}

/** Plain words for a wallet that trades like a bot, or has too few trades, shown instead of findings. */
export const BOT_REASON = (perDay: number, viewer: Viewer = "other") =>
  `${viewer === "owner" ? "Your wallet" : "This wallet"} trades like a bot, about ${Math.round(perDay).toLocaleString("en-US")} trades a day, so Chief doesn't read habits from it.`;
export const TOO_FEW_REASON = "Not enough trades yet to see your habits: Chief needs a few more buys and sales.";
export const TOO_FEW_REASON_OTHER = "Not enough trades yet to see this wallet's habits: Chief needs a few more buys and sales.";

/** Whether there is enough to read at all: enough trades in the window, or enough tokens with results all time. */
export function enoughToRead(prepared: Prepared, pnl: PnlEntry[] | null): boolean {
  const closed = boughtAndSold(pnl ?? []).length;
  return prepared.trades.length >= MIN_TRADES || closed >= MIN_CLOSED_TOKENS;
}
