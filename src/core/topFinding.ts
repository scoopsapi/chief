// The wallet's strongest findings, strongest first: what a person should see before any per-holding line. Pure: it reads
// only what a look and the agent already hold (the holdings and their pools, the profit and loss, the trading reading,
// today's whys, the tokenized stocks, the empty accounts, and the sharp moves the watcher caught), and calls nothing.
// Code writes every word, for whoever reads it ("you" for the wallet's owner, "this wallet" for anyone else); every
// number in a line is one of its figures, tied to the calls behind it.
//
// The order (the Dec 12 evaluation of 30 ordinary wallets, chief-eval/findings.md "the strongest finding first"):
// 1. what is real: a holding Chief left out of the total, or a counted one worth a lot against all its pools;
// 2. money, the largest in dollars of: (a) what it paid for what it holds against what that is worth now, (b) a
//    holding's move over the last day (or a sharp move the watcher caught) with a real cause found, (c) money put into
//    tokens after they had dropped against what it is worth now;
// 3. other habits: buying back soon after losing sales, holding losers much longer;
// 4. one token at least half the wallet;
// 5. a tokenized stock that moved with its other versions;
// 6. housekeeping, on the owner's own wallet only: SOL sitting in empty token accounts.
// At most one finding of each kind, the top three kept. When none fires: one quiet line, with what the wallet holds.
import { isStable } from "./behavior";
import { cleanSymbol, shortAddress } from "./detectors/format";
import { cleanText } from "./sanitize";
import { spamReason, thinMarketReason } from "./spam";
import { tradingIsCurrent } from "./tradingFresh";
import { judge } from "./verdict";
import { judgeForReclaim } from "./policy";
import { DEFAULT_THRESHOLDS } from "./types";
import { whyHasCause, whyHoldsNow, whyIsCurrent } from "./whyFresh";
import type { CaughtItem, Fact, Finding, FindingKind, HoldingRow, HoldingWhy, Portfolio, RwaInfo, TradingAnalysis, TradingFinding, WalletSnapshot } from "./types";

// ------------------------------------------------------------------------------------------- our thresholds

/** Rule 1, left out: the holdings Chief does not count add up to at least this... */
export const LEFT_OUT_MIN_USD = 100;
/** ...or to at least this share of the counted total (and at least LEFT_OUT_SHARE_MIN_USD). */
export const LEFT_OUT_SHARE = 0.1;
export const LEFT_OUT_SHARE_MIN_USD = 10;
/** Rule 1, thin market: a counted holding (not SOL, a stablecoin or a tokenized stock) worth at least this... */
export const THIN_MIN_USD = 50;
/** ...and at least this share of the wallet... */
export const THIN_MIN_SHARE = 0.1;
/** ...and worth more than this share of all its pools' money together. */
export const THIN_POOL_SHARE = 0.2;
/** Rule 2a, paid against now, all held tokens with a buy price: at least this many dollars apart... */
export const PAID_MIN_USD = 100;
/** ...and at least this far apart. */
export const PAID_MIN_PCT = 10;
/** Rule 2a, else one holding: worth at least this, at least this far from its buy price, and this many dollars. */
export const PAID_ONE_MIN_VALUE_USD = 100;
export const PAID_ONE_MIN_PCT = 15;
export const PAID_ONE_MIN_USD = 50;
/** Rule 2b, a move with a cause: at least this many dollars, and at least this share of the wallet. */
export const MOVE_MIN_USD = 50;
export const MOVE_MIN_SHARE = 0.05;
/** Rule 2b, a sharp move the watcher caught counts for this long. */
export const CAUGHT_WITHIN_MS = 24 * 3600_000;
/** Rule 2c: put into tokens after they dropped, minus what that is worth now, at least this. */
export const FALLERS_MIN_USD = 100;
/** Rule 3: bought back after at least this share of losing sales (holding losers longer is behavior.ts HOLD_RATIO). */
export const REBUY_MIN_SHARE = 0.25;
/** Rule 4: one token (not SOL or a stablecoin) at least this share of the wallet. */
export const ONE_TOKEN_SHARE = 0.5;
/** Rule 5: a tokenized stock worth at least this, whose other versions moved at least this far over the day. */
export const STOCK_MIN_USD = 50;
export const STOCK_MIN_PCT = 2;
/** Rule 6: empty token accounts holding at least this much SOL. */
export const HOUSEKEEPING_MIN_SOL = 0.05;
/** At most this many findings. */
export const MAX_FINDINGS = 3;

const WSOL = "So11111111111111111111111111111111111111112";
const LAMPORTS = 1_000_000_000;

// ------------------------------------------------------------------------------------------- input

export type FindingInput = {
  at: string;
  /** Who reads it: the wallet's owner ("you"), or anyone else ("this wallet"). */
  viewer: "owner" | "other";
  portfolio: Portfolio;
  /** Every holding this look (holdingRows), counted or not, with its pools' reserve, whether CoinGecko lists it, and its
   * average buy price from the profit and loss (both pages, look.ts). */
  rows: HoldingRow[];
  callIds: {
    pnl: string | null; // the profit and loss call (or calls: pnlByMint names the second's tokens)
    pnlByMint?: Record<string, string>;
    markets: Record<string, string>; // mint -> the market call (price, pools' reserve)
    prices: string[]; // the 24-hour price calls
    accounts: string[]; // the token accounts read from Solana
    solUsd: string | null;
  };
  trading?: TradingAnalysis | null;
  whys?: Record<string, HoldingWhy>;
  rwa?: Record<string, RwaInfo>;
  /** By mint, for the holdings: the token amounts CoinGecko's profit and loss says were bought and sold, all time, and
   * its sale count (rule 2a prices only the part bought and still held). Absent: nothing is known as bought. */
  bought?: Record<string, { boughtAmount: number | null; soldAmount: number | null; sells: number }>;
  /** Empty token accounts that can be closed, and the SOL they hold. */
  emptyAccounts?: { count: number; lamports: number } | null;
  /** The sharp moves the watcher caught (state.caught), newest first. */
  caught?: CaughtItem[];
  /** Whether a why names a real cause: the why rules' own test (whyFresh.ts whyHasCause) unless one is given. */
  hasCause?: (w: HoldingWhy) => boolean;
};

/** A comparison with the bigger price a token stands for (whyFresh.ts judgeAgainst): it names something. */
const COMPARISONS = new Set(["same", "apart", "beyond", "unmoved"]);
/**
 * Whether a holding's why names something real: one of the case file's causes (judge marks it a cause: liquidity
 * pulled, barely traded, one wallet, its sector, big sells or buys, holders leaving...), or a comparison with the coin or
 * tokenized stock it stands for. "No clear cause", "a small move", "it moved with the market" or a headline: no.
 * A stand-in with the same answers as the why rules' own whyHasCause (branch whys-p5p6, whyFresh.ts, not on main yet),
 * except that a why saved with no basis is "no" here; once that lands, it replaces this as the default.
 */
export function whyHasCauseHere(w: HoldingWhy): boolean {
  const b = w.basis;
  if (!b) return false;
  if (COMPARISONS.has(b.answer)) return true;
  if (w.changePct === null) return false;
  return judge({ ...b.evidence, movePct: w.changePct }).verdicts.some((v) => v.code === b.answer && v.cause);
}

// ------------------------------------------------------------------------------------------- words and numbers

function voice(viewer: FindingInput["viewer"]) {
  const other = viewer === "other";
  return {
    other,
    You: other ? "This wallet" : "You",
    you: other ? "this wallet" : "you",
    it: other ? "it" : "you", // a later mention
    hold: other ? "holds" : "hold",
    your: other ? "its" : "your",
    Your: other ? "Its" : "Your",
    wallet: other ? "this wallet" : "your wallet",
    walletS: other ? "this wallet's" : "your",
    costing: other ? "costing this wallet" : "costing you",
    addTo: other ? "to this wallet" : "to your wallet",
  };
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
/** At least `min`, allowing for floating point (900 against 1,000 is 10% apart, not 9.999...%). */
const atLeast = (x: number, min: number) => x >= min - 1e-9 * Math.abs(min);
/** "$152,938", "$958", "$4.06", "under $0.01": whole dollars from $10, cents below. */
export function money(usd: number): string {
  const a = Math.abs(usd);
  if (a === 0) return "$0";
  if (a < 0.01) return "under $0.01";
  if (a < 10) return `$${a.toFixed(2)}`;
  return `$${Math.round(a).toLocaleString("en-US")}`;
}
/** "+324%", "−75%", "+6.1%": whole percents from 10%, one decimal below. A move short of 100% never prints as 100%
 * ("−99.5%", "−99.9%"): a fall of 100% is all of it. */
export function signedPct(p: number): string {
  const a = Math.abs(p);
  let t = a >= 10 ? Math.round(a).toLocaleString("en-US") : a.toFixed(1);
  if (a < 100 && Number(t.replace(/,/g, "")) >= 100) t = (Math.floor(a * 10) / 10).toFixed(1);
  return `${p > 0 ? "+" : p < 0 ? "−" : ""}${t}%`;
}
const plainPct = (p: number) => signedPct(p).replace(/^[+−]/, "");
const sharePct = (share: number) => `${Math.round(share * 100)}%`;
const sol = (lamports: number) => `${(lamports / LAMPORTS).toFixed(2)} SOL`;
const symbolOf = (r: { symbol: string | null; mint: string }) => cleanSymbol(r.symbol) || shortAddress(r.mint);
const endSentence = (t: string) => (/[.!?…]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
const sentence = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);

/** Facts for one finding, numbered f1, f2... in order. */
class Figures {
  readonly list: Fact[] = [];
  constructor(private readonly asOf: string) {}
  add(label: string, value: number | string, unit: Fact["unit"], display: string, callIds: (string | null | undefined)[], ours = false): string {
    this.list.push({ id: `f${this.list.length + 1}`, label, value, unit, display, callIds: [...new Set(callIds.filter((c): c is string => !!c))], asOf: this.asOf, ...(ours ? { ours: true } : {}) });
    return display;
  }
}

type Draft = Omit<Finding, "at"> & { usd: number };

// ------------------------------------------------------------------------------------------- the rules

/** The holdings the total counts (not hidden), with a value. */
function counted(input: FindingInput): HoldingRow[] {
  const hidden = new Set((input.portfolio.hidden ?? []).map((r) => r.mint));
  return input.rows.filter((r) => finite(r.valueUsd) && r.valueUsd > 0 && !hidden.has(r.mint));
}
const totalOf = (input: FindingInput) => input.portfolio.valueUsd ?? 0;
const notSolOrStable = (r: HoldingRow) => !r.native && r.mint !== WSOL && !isStable(r);
const isStock = (input: FindingInput, mint: string) => !!input.rwa?.[mint];
const marketCall = (input: FindingInput, mint: string) => input.callIds.markets[mint];
const pnlCall = (input: FindingInput, mint: string) => input.callIds.pnlByMint?.[mint] ?? input.callIds.pnl;

/** Rule 1: what Chief left out of the total. */
function leftOut(input: FindingInput): Draft | null {
  const hidden = (input.portfolio.hidden ?? []).filter((r) => finite(r.valueUsd)).sort((a, b) => (b.valueUsd as number) - (a.valueUsd as number));
  const sum = hidden.reduce((s, r) => s + (r.valueUsd as number), 0);
  const total = totalOf(input);
  if (!hidden.length || !(sum >= LEFT_OUT_MIN_USD || (sum >= LEFT_OUT_SHARE_MIN_USD && total > 0 && sum >= LEFT_OUT_SHARE * total))) return null;
  const v = voice(input.viewer);
  const top = hidden[0];
  const f = new Figures(input.at);
  const spam = spamReason(top);
  // A name that looks like spam is never shown: the token goes by its short address.
  const name = spam ? `a token (${shortAddress(top.mint)})` : symbolOf(top);
  const topUsd = f.add(`what CoinGecko's price puts ${spam ? "that token" : name} at`, top.valueUsd as number, "usd", money(top.valueUsd as number), [marketCall(input, top.mint), ...input.callIds.accounts]);
  // The approved form (the same words as the hidden list, spam.ts thinMarketReason): what its trading pools hold, and that it is
  // far less than the holding is shown at. Never that it "couldn't be sold": not true of every unlisted token.
  const poolsHold =
    finite(top.reserveUsd) && top.reserveUsd >= 1
      ? `about ${f.add("all the money in its pools together (CoinGecko)", top.reserveUsd, "usd", `$${Math.round(top.reserveUsd).toLocaleString("en-US")}`, [marketCall(input, top.mint)])}`
      : f.add("all the money in its pools together (CoinGecko)", top.reserveUsd ?? 0, "usd", "less than $1", [marketCall(input, top.mint)]);
  const why = spam ? `${/^it /.test(spam) ? spam : `it has ${spam}`}, so it is likely spam` : `its trading pools hold ${poolsHold} in all, far less than it is shown at`;
  let line: string;
  if (hidden.length === 1) {
    line = `Chief left out ${topUsd} of ${name} from ${v.walletS} total: ${why}.`;
  } else {
    const all = f.add("what CoinGecko's prices put every holding Chief left out at (our sum)", sum, "usd", money(sum), [...hidden.map((r) => marketCall(input, r.mint)), ...input.callIds.accounts], true);
    const n = f.add("holdings Chief left out", hidden.length, "count", String(hidden.length), input.callIds.accounts, true);
    // "Most of it" only when it is more than half of what was left out; else just the largest.
    const which = (top.valueUsd as number) > sum / 2 ? `most of it ${name}` : `the largest ${name}`;
    line = `Chief left out ${all} in ${n} tokens from ${v.walletS} total, ${which} (${topUsd}): ${why}.`;
  }
  return { kind: "not_counted", rule: 1, line, figures: f.list, mint: top.mint, usd: sum };
}

/** Rule 1: a counted holding worth a lot against all its pools' money (not SOL, a stablecoin or a tokenized stock). */
function thinMarkets(input: FindingInput): HoldingRow[] {
  const total = totalOf(input);
  if (!(total > 0)) return [];
  return counted(input).filter(
    (r) =>
      notSolOrStable(r) &&
      !isStock(input, r.mint) &&
      thinMarketReason(r) === null &&
      (r.valueUsd as number) >= THIN_MIN_USD &&
      (r.valueUsd as number) >= THIN_MIN_SHARE * total &&
      finite(r.reserveUsd) &&
      (r.valueUsd as number) > THIN_POOL_SHARE * r.reserveUsd,
  );
}
function thinMarket(input: FindingInput): Draft | null {
  const r = thinMarkets(input).sort((a, b) => (b.valueUsd as number) - (a.valueUsd as number))[0];
  if (!r) return null;
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const share = (r.valueUsd as number) / totalOf(input);
  const sym = symbolOf(r);
  const pct = f.add(`${sym}'s share of ${v.walletS} total (our sum)`, share * 100, "pct", sharePct(share), [marketCall(input, r.mint), ...input.callIds.accounts], true);
  const usd = f.add(`what ${v.you} ${v.hold} of ${sym}, at CoinGecko's price`, r.valueUsd as number, "usd", money(r.valueUsd as number), [marketCall(input, r.mint), ...input.callIds.accounts]);
  const pools = f.add(`all the money in ${sym}'s pools together (CoinGecko)`, r.reserveUsd as number, "usd", money(r.reserveUsd as number), [marketCall(input, r.mint)]);
  return { kind: "thin_market", rule: 1, line: `${sym} is ${pct} of ${v.wallet} (${usd}), but all its trading pools (where it's bought and sold) together hold only ${pools}: selling it would move its price a lot.`, figures: f.list, mint: r.mint, usd: r.valueUsd as number };
}

/** Whole tokens as printed: "99", "1,400,336", "2.5", "0.0123". */
export function tokenCount(n: number): string {
  if (n >= 10) return Math.round(n).toLocaleString("en-US");
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return String(Number(n.toPrecision(3)));
}

/** A held amount counts as wholly bought when the bought part is at least this share of it (rounding). */
const WHOLE_SHARE = 0.99;

/**
 * Rule 2a: what it paid for what it holds, against what that is worth now. Only the part of each holding the wallet
 * bought and still holds is priced: at most what it holds, and at most what it bought minus what it sold (CoinGecko's
 * token amounts). Tokens that came in another way (a transfer, an airdrop, a reward) have no buy price, so "held
 * amount times average buy price" would count them as paid for (Dec 12: a wallet holding about 250 CRCLx had bought and
 * still held about 99, so "paid $15,350" was 2.5 times too much). A token whose bought part is unknown or none is left
 * out; a holding only partly bought says so.
 */
function paidVsNow(input: FindingInput): Draft | null {
  const thin = new Set(thinMarkets(input).map((r) => r.mint));
  const rows = counted(input).filter((r) => notSolOrStable(r) && !thin.has(r.mint));
  const parts = rows
    .map((r) => {
      const b = input.bought?.[r.mint];
      const avg = r.avgBuyUsd;
      const price = r.priceUsd;
      if (!b || !finite(avg) || !(avg > 0) || !finite(price) || !finite(b.boughtAmount) || !(b.boughtAmount > 0)) return null;
      const sold = finite(b.soldAmount) ? b.soldAmount : b.sells === 0 ? 0 : null;
      if (sold === null) return null;
      const part = Math.min(r.amount, b.boughtAmount - sold);
      if (!(part > 0)) return null;
      return { r, part, whole: part >= WHOLE_SHARE * r.amount, paid: part * avg, now: part * price };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  if (!parts.length) return null;
  const v = voice(input.viewer);
  const paid = parts.reduce((s, x) => s + x.paid, 0);
  const now = parts.reduce((s, x) => s + x.now, 0);
  const pct = paid > 0 ? (now / paid - 1) * 100 : 0;
  const one = (x: (typeof parts)[number]): Draft => {
    const f = new Figures(input.at);
    const sym = symbolOf(x.r);
    const xPct = (x.now / x.paid - 1) * 100;
    const calls = [pnlCall(input, x.r.mint), marketCall(input, x.r.mint)];
    if (x.whole) {
      const p = f.add(`what ${v.you} paid for the ${sym} ${v.you} ${v.hold}: ${v.your} average buy price times the amount held, all of it bought (CoinGecko's profit and loss; our math)`, x.paid, "usd", money(x.paid), [...calls, ...input.callIds.accounts], true);
      const n = f.add("what it is worth now, at CoinGecko's price", x.now, "usd", money(x.now), [marketCall(input, x.r.mint), ...input.callIds.accounts]);
      const c = f.add("the change since (our math)", xPct, "pct", signedPct(xPct), calls, true);
      return { kind: "paid_vs_now", rule: 2, line: `${v.You} paid about ${p} for ${v.your} ${sym}, at ${v.your} average buy price. It is worth ${n} now (${c}).`, figures: f.list, mint: x.r.mint, usd: Math.abs(x.now - x.paid) };
    }
    const amt = f.add(`the ${sym} ${v.you} bought and still ${v.hold}: what was bought minus what was sold, at most what is held (CoinGecko's profit and loss; our math)`, x.part, "tokens", `${tokenCount(x.part)} ${sym}`, [pnlCall(input, x.r.mint), ...input.callIds.accounts], true);
    const p = f.add(`what ${v.you} paid for those, at ${v.your} average buy price (our math)`, x.paid, "usd", money(x.paid), calls, true);
    const n = f.add("what those are worth now, at CoinGecko's price (our math)", x.now, "usd", money(x.now), calls, true);
    const c = f.add("the change since (our math)", xPct, "pct", signedPct(xPct), calls, true);
    return { kind: "paid_vs_now", rule: 2, line: `${v.You} paid about ${p} for the ${amt} ${v.it} bought and still ${v.hold}, at ${v.your} average buy price. They are worth ${n} now (${c}).`, figures: f.list, mint: x.r.mint, usd: Math.abs(x.now - x.paid) };
  };
  if (atLeast(Math.abs(now - paid), PAID_MIN_USD) && atLeast(Math.abs(pct), PAID_MIN_PCT)) {
    if (parts.length === 1) return one(parts[0]);
    const f = new Figures(input.at);
    const calls = [...new Set(parts.flatMap((x) => [pnlCall(input, x.r.mint), marketCall(input, x.r.mint)]))];
    // Every token it holds (of a dollar or more, SOL and stablecoins aside) was wholly bought: "the tokens it holds";
    // else only what it bought and still holds, of how many tokens.
    const all = parts.every((x) => x.whole) && rows.filter((r) => (r.valueUsd as number) >= 1).every((r) => parts.some((x) => x.r.mint === r.mint));
    if (all) {
      const p = f.add(`what ${v.you} paid for the tokens ${v.you} ${v.hold}: each one's average buy price times the amount held, all of it bought (CoinGecko's profit and loss; our sum; SOL and stablecoins left out)`, paid, "usd", money(paid), [...calls, ...input.callIds.accounts], true);
      const n = f.add("what those tokens are worth now, at CoinGecko's prices (our sum)", now, "usd", money(now), [...calls, ...input.callIds.accounts], true);
      const c = f.add("the change since (our math)", pct, "pct", signedPct(pct), calls, true);
      return { kind: "paid_vs_now", rule: 2, line: `${v.You} paid about ${p} for the tokens ${v.it} ${v.hold} now, at ${v.your} average buy prices. They are worth ${n} (${c}).`, figures: f.list, usd: Math.abs(now - paid) };
    }
    const p = f.add(`what ${v.you} paid for what ${v.you} bought and still ${v.hold}: for each token, what was bought minus what was sold (at most what is held) times its average buy price (CoinGecko's profit and loss; our sum; SOL and stablecoins left out)`, paid, "usd", money(paid), [...calls, ...input.callIds.accounts], true);
    const n = f.add("what that is worth now, at CoinGecko's prices (our sum)", now, "usd", money(now), [...calls, ...input.callIds.accounts], true);
    const c = f.add("the change since (our math)", pct, "pct", signedPct(pct), calls, true);
    const k = f.add("tokens it is about", parts.length, "count", `${parts.length} tokens`, calls, true);
    return { kind: "paid_vs_now", rule: 2, line: `${v.You} paid about ${p} for what ${v.it} bought and still ${v.hold} of ${k}, at ${v.your} average buy prices. That is worth ${n} now (${c}).`, figures: f.list, usd: Math.abs(now - paid) };
  }
  const single = parts
    .filter((x) => x.now >= PAID_ONE_MIN_VALUE_USD && atLeast(Math.abs((x.now / x.paid - 1) * 100), PAID_ONE_MIN_PCT) && atLeast(Math.abs(x.now - x.paid), PAID_ONE_MIN_USD))
    .sort((a, b) => Math.abs(b.now - b.paid) - Math.abs(a.now - a.paid))[0];
  return single ? one(single) : null;
}

/** The dollars a move of `pct` made on a holding now worth `value`. */
const moveUsd = (value: number, pct: number) => (pct > -100 ? value - value / (1 + pct / 100) : -value);
const moveFloor = (input: FindingInput) => Math.max(MOVE_MIN_USD, MOVE_MIN_SHARE * totalOf(input));

/** Rule 2b: a holding's move over the last day, with a real cause found. */
function moveCause(input: FindingInput): Draft | null {
  const hasCause = input.hasCause ?? whyHasCause;
  const at = Date.parse(input.at);
  const best = counted(input)
    .filter((r) => finite(r.change24hPct))
    .map((r) => ({ r, usd: moveUsd(r.valueUsd as number, r.change24hPct as number), w: input.whys?.[r.mint] }))
    .filter((x) => atLeast(Math.abs(x.usd), moveFloor(input)) && x.w && whyIsCurrent(x.w) && whyHoldsNow(x.w, x.r.change24hPct, at) && hasCause(x.w))
    .sort((a, b) => Math.abs(b.usd) - Math.abs(a.usd))[0];
  if (!best) return null;
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const sym = symbolOf(best.r);
  const pct = best.r.change24hPct as number;
  const size = f.add(`${sym}'s price change over the last day (CoinGecko)`, pct, "pct", plainPct(pct), input.callIds.prices);
  const usd = f.add("what that did to the holding, in dollars (our math)", best.usd, "usd", money(best.usd), [...input.callIds.prices, marketCall(input, best.r.mint)], true);
  // Code's own words (why.ts), used whole as the brief does (brief.ts moverLine).
  const why = best.w!.verdict.trim();
  f.add("why it moved (our rules, from CoinGecko's data)", why, "text", why, best.w!.callIds, true);
  const did = best.usd < 0 ? `${v.costing} ${usd}` : `adding ${usd} ${v.addTo}`;
  return { kind: "move_cause", rule: 2, line: `${sym} ${pct < 0 ? "fell" : "rose"} ${size} over the last day, ${did}. ${endSentence(sentence(why))}`, figures: f.list, mint: best.r.mint, usd: Math.abs(best.usd) };
}

/** Rule 2b: a sharp move the watcher caught in the last day, with a real cause found. */
function caughtMove(input: FindingInput, skip: Set<string>): Draft | null {
  const at = Date.parse(input.at);
  const best = (input.caught ?? [])
    .filter((c): c is Extract<CaughtItem, { kind: "move" }> => c.kind === "move")
    .filter((c) => !skip.has(c.mint) && c.cause && !!c.why && finite(c.usd) && atLeast(Math.abs(c.usd), moveFloor(input)) && at - Date.parse(c.at) <= CAUGHT_WITHIN_MS && at >= Date.parse(c.at))
    .sort((a, b) => Math.abs(b.usd as number) - Math.abs(a.usd as number))[0];
  if (!best) return null;
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const sym = cleanSymbol(best.symbol) || shortAddress(best.mint);
  const size = f.add(`the move the watcher saw (CoinGecko's prices, ${best.windowMinutes} minutes apart)`, best.changePct, "pct", plainPct(best.changePct), [best.runId], true);
  const mins = f.add("how quickly it moved", best.windowMinutes, "text", `${best.windowMinutes} minutes`, [], true);
  const usd = f.add("about what that did to the holding, in dollars (our math)", best.usd as number, "usd", money(best.usd as number), [best.runId], true);
  const why = (best.why ?? "").trim();
  f.add("why it moved (our rules, from CoinGecko's data)", why, "text", why, [best.runId], true);
  const did = (best.usd as number) < 0 ? `${v.costing} ${usd}` : `adding ${usd} ${v.addTo}`;
  return { kind: "caught_move", rule: 2, line: `Chief caught ${sym} ${best.changePct < 0 ? "falling" : "rising"} ${size} in ${mins}, ${did}. ${endSentence(sentence(why))}`, figures: f.list, mint: best.mint, usd: Math.abs(best.usd as number) };
}

/** A reading of the wallet's trading that may be shown: today's wording rules, and read. */
function trading(input: FindingInput): TradingAnalysis | null {
  const t = input.trading;
  return t && t.status === "ok" && tradingIsCurrent(t) ? t : null;
}
const habit = (t: TradingAnalysis | null, id: TradingFinding["id"]) => t?.findings.find((f) => f.id === id) ?? null;
const num = (f: Fact | undefined) => (f && typeof f.value === "number" && Number.isFinite(f.value) ? f.value : null);
const daysOf = (t: TradingAnalysis) => (t.window?.complete ? 30 : Math.max(1, Math.round(t.window?.days ?? 30)));
const copy = (f: Figures, fact: Fact) => f.add(fact.label, fact.value, fact.unit, fact.display, fact.callIds, fact.ours);

/** Rule 2c: money put into tokens after they had dropped, against what those buys are worth now. */
function addedToFallers(input: FindingInput): Draft | null {
  const t = trading(input);
  const h = habit(t, "added_to_fallers");
  if (!t || !h) return null;
  // behavior.ts addedToFallers: facts a (tokens), b (drop), c (what went in), d (move since), g (worth now).
  const [, , inF, , nowF] = h.facts;
  const put = num(inF);
  const worth = num(nowF);
  if (put === null || worth === null || !atLeast(put - worth, FALLERS_MIN_USD)) return null;
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const a = f.add(inF.label, put, "usd", money(put), inF.callIds, true);
  const b = f.add(nowF.label, worth, "usd", money(worth), nowF.callIds, true);
  return { kind: "added_to_fallers", rule: 2, line: `In the last ${daysOf(t)} days ${v.you} put ${a} into tokens after they had dropped well below ${v.your} earlier buy. At today's prices those buys would be worth ${b}.`, figures: f.list, usd: put - worth };
}

/** Rule 3: buying the same token again soon after selling it at a loss, after at least a quarter of losing sales. Ranks
 * below holding losers, which carries what those sales lost. */
function rebuy(input: FindingInput): Draft | null {
  const t = trading(input);
  const h = habit(t, "rebuy_after_loss");
  if (!t || !h) return null;
  // behavior.ts rebuyAfterLoss: facts a (sales followed by a buy back), b (losing sales), c (the hours), f (back in).
  const [againF, losingF] = h.facts;
  const again = num(againF);
  const losing = num(losingF);
  if (again === null || losing === null || !(losing > 0) || !atLeast(again / losing, REBUY_MIN_SHARE)) return null;
  const backF = h.facts.find((x) => x.unit === "usd");
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const a = copy(f, againF);
  const b = f.add(losingF.label, losing, "count", `${losing} losing sales`, losingF.callIds, losingF.ours);
  const back = backF && num(backF) !== null ? f.add(backF.label, num(backF) as number, "usd", money(num(backF) as number), backF.callIds, true) : null;
  return {
    kind: "rebuy_after_loss",
    rule: 3,
    line: `In the last ${daysOf(t)} days ${v.you} bought the same token again within a day after ${a} of ${v.your} ${b}${back ? `, putting ${back} back in` : ""}.`,
    figures: f.list,
    // What went back in is money spent again, not lost: it never outranks a habit's losses (holding losers).
    usd: 0,
  };
}

/** Rule 3: holding losing tokens much longer than winners. */
function holdLosers(input: FindingInput): Draft | null {
  const t = trading(input);
  const h = habit(t, "hold_losers");
  if (!t || !h) return null;
  // behavior.ts holdLosers: facts a (loss hold), b (win hold), c (losing sales), d, e, f (what they lost).
  const [lossF, winF, countF] = h.facts;
  const lostF = h.facts.find((x) => x.unit === "usd");
  if (!lossF || !winF || !countF) return null;
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const a = copy(f, lossF);
  const b = copy(f, winF);
  const lost = lostF && num(lostF) !== null ? f.add(lostF.label, num(lostF) as number, "usd", money(num(lostF) as number), lostF.callIds, true) : null;
  const n = num(countF);
  const c = n !== null ? f.add(countF.label, n, "count", `${n} losing sales`, countF.callIds, countF.ours) : null;
  return {
    kind: "hold_losers",
    rule: 3,
    line: `In the last ${daysOf(t)} days ${v.you} typically held a losing token ${a} before selling it, and a winner ${b}.${lost && c ? ` Those ${c} lost ${lost}.` : ""}`,
    figures: f.list,
    usd: lost ? (num(lostF) as number) : 0,
  };
}

/** Rule 4: one token (not SOL or a stablecoin) is at least half the wallet. */
function oneToken(input: FindingInput): Draft | null {
  const total = totalOf(input);
  if (!(total > 0)) return null;
  const r = counted(input).filter((x) => notSolOrStable(x) && atLeast(x.valueUsd as number, ONE_TOKEN_SHARE * total)).sort((a, b) => (b.valueUsd as number) - (a.valueUsd as number))[0];
  if (!r) return null;
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const share = (r.valueUsd as number) / total;
  const sym = symbolOf(r);
  const usd = f.add(`what ${v.you} ${v.hold} of ${sym}, at CoinGecko's price`, r.valueUsd as number, "usd", money(r.valueUsd as number), [marketCall(input, r.mint), ...input.callIds.accounts]);
  if (Math.round(share * 100) >= 100) return { kind: "one_token", rule: 4, line: `All of ${v.wallet} is one token: ${sym} (${usd}).`, figures: f.list, mint: r.mint, usd: r.valueUsd as number };
  const pct = f.add(`${sym}'s share of ${v.walletS} total (our sum)`, share * 100, "pct", sharePct(share), [marketCall(input, r.mint), ...input.callIds.accounts], true);
  return { kind: "one_token", rule: 4, line: `${pct} of ${v.wallet} is one token: ${sym} (${usd}).`, figures: f.list, mint: r.mint, usd: r.valueUsd as number };
}

/** Rule 5: a tokenized stock held moved with its other versions (the why's comparison). */
function stockMoved(input: FindingInput): Draft | null {
  const at = Date.parse(input.at);
  const best = counted(input)
    .filter((r) => isStock(input, r.mint) && (r.valueUsd as number) >= STOCK_MIN_USD)
    .map((r) => ({ r, w: input.whys?.[r.mint] }))
    .filter((x) => x.w && whyIsCurrent(x.w) && x.w.basis?.other?.kind === "stock" && atLeast(Math.abs(x.w.basis.other.pct), STOCK_MIN_PCT) && whyHoldsNow(x.w, x.r.change24hPct, at))
    .sort((a, b) => (b.r.valueUsd as number) * Math.abs(b.w!.basis!.other!.pct) - (a.r.valueUsd as number) * Math.abs(a.w!.basis!.other!.pct))[0];
  if (!best) return null;
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const name = cleanText(input.rwa![best.r.mint].name, 40) || symbolOf(best.r);
  const pct = best.w!.basis!.other!.pct;
  const moved = f.add(`how ${name}'s other tokenized versions moved over the last day (the middle one, CoinGecko)`, pct, "pct", signedPct(pct), best.w!.callIds);
  const usd = f.add(`what ${v.you} ${v.hold} of it, at CoinGecko's price`, best.r.valueUsd as number, "usd", money(best.r.valueUsd as number), [marketCall(input, best.r.mint), ...input.callIds.accounts]);
  return { kind: "stock_moved", rule: 5, line: `${name} moved ${moved} over the last day across its tokenized versions; ${v.you} ${v.hold} ${usd} of it.`, figures: f.list, mint: best.r.mint, usd: Math.abs(moveUsd(best.r.valueUsd as number, pct)) };
}

/** Rule 6, the owner's own wallet only: SOL sitting in empty token accounts. */
function housekeeping(input: FindingInput): Draft | null {
  const e = input.emptyAccounts;
  if (input.viewer !== "owner" || !e || e.count < 1 || !atLeast(e.lamports / LAMPORTS, HOUSEKEEPING_MIN_SOL)) return null;
  const f = new Figures(input.at);
  const s = f.add("SOL held in empty token accounts (Solana)", e.lamports / LAMPORTS, "sol", sol(e.lamports), input.callIds.accounts);
  const n = f.add("empty token accounts that can be closed (Solana)", e.count, "count", `${e.count} empty token account${e.count === 1 ? "" : "s"}`, input.callIds.accounts);
  const solRow = input.rows.find((r) => r.native);
  const usdV = finite(solRow?.priceUsd) ? (e.lamports / LAMPORTS) * (solRow!.priceUsd as number) : null;
  const usd = usdV !== null && usdV >= 0.01 ? f.add("what that SOL is worth now (CoinGecko's SOL price)", usdV, "usd", money(usdV), [input.callIds.solUsd], true) : null;
  return { kind: "housekeeping", rule: 6, line: `About ${s}${usd ? ` (${usd})` : ""} sits in ${n} in your wallet; closing them gives it back to you.`, figures: f.list, usd: usdV ?? 0 };
}

/** Nothing stands out: one line, with what the wallet holds in one clause. */
function quiet(input: FindingInput): Finding {
  const v = voice(input.viewer);
  const f = new Figures(input.at);
  const total = input.portfolio.valueUsd;
  const rows = counted(input).sort((a, b) => (b.valueUsd as number) - (a.valueUsd as number));
  let holds: string;
  if (!finite(total) || total <= 0 || !rows.length) holds = "It holds nothing Chief can put a price on.";
  else {
    const t = f.add(`what ${v.wallet} holds, at CoinGecko's prices (the total Chief counts)`, total, "usd", money(total), input.portfolio.callIds);
    const top = rows[0];
    const share = (top.valueUsd as number) / total;
    const sym = top.native ? "SOL" : symbolOf(top);
    const n = input.portfolio.holdings.length + input.portfolio.more.count;
    if (Math.round(share * 100) >= 100) holds = `It holds ${t}, all in ${sym}.`;
    else if (share >= 0.5) holds = `It holds ${t}, mostly ${sym} (${f.add(`${sym}'s share of the total (our sum)`, share * 100, "pct", sharePct(share), input.portfolio.callIds, true)}).`;
    else holds = `It holds ${t} across ${f.add("holdings Chief counts", n, "count", `${n} tokens`, input.portfolio.callIds, true)}.`;
  }
  return { kind: "quiet", rule: 0, line: `Nothing stands out in ${v.wallet} today. ${holds}`, figures: f.list, at: input.at };
}

// ------------------------------------------------------------------------------------------- the order

/**
 * The wallet's strongest findings, strongest first, at most MAX_FINDINGS and one of each kind: rule 1, then rule 2's
 * largest in dollars, then rules 3 (largest first), 4, 5 and 6. Nothing fired: exactly one quiet finding.
 */
export function topFindings(input: FindingInput): Finding[] {
  const drafts: Draft[] = [];
  const push = (d: Draft | null) => {
    if (d) drafts.push(d);
  };
  push(leftOut(input));
  push(thinMarket(input));
  push(paidVsNow(input));
  const move = moveCause(input);
  push(move);
  push(caughtMove(input, new Set(move?.mint ? [move.mint] : [])));
  push(addedToFallers(input));
  push(rebuy(input));
  push(holdLosers(input));
  push(oneToken(input));
  push(stockMoved(input));
  push(housekeeping(input));
  // Within a rule, the most dollars first (rule 1 and rule 2 are each "the largest in dollars").
  drafts.sort((a, b) => a.rule - b.rule || b.usd - a.usd);
  const seen = new Set<FindingKind>();
  const out: Finding[] = [];
  for (const d of drafts) {
    if (seen.has(d.kind)) continue;
    seen.add(d.kind);
    out.push({ ...d, usd: Math.round(d.usd * 100) / 100, at: input.at });
    if (out.length >= MAX_FINDINGS) break;
  }
  return out.length ? out : [quiet(input)];
}

// ------------------------------------------------------------------------------------------- from a look, and what was caught

/** The holdings, empty accounts and call ids a look gathered, as topFindings reads them (the agent adds the rest). */
export function lookInput(s: WalletSnapshot, rows: HoldingRow[], portfolio: Portfolio): Pick<FindingInput, "portfolio" | "rows" | "callIds" | "emptyAccounts" | "rwa" | "bought"> {
  // Empty token accounts the owner could close: the reclaim card's own test (policy.ts judgeForReclaim "empty"), so
  // "closing them gives it back" never counts one it would leave alone (frozen, another's close right, fees held...).
  const empty = s.accounts.filter((a) => judgeForReclaim(a, s, DEFAULT_THRESHOLDS).use === "empty");
  return {
    portfolio,
    rows,
    callIds: { pnl: s.callIds.pnl, ...(s.callIds.pnlByMint ? { pnlByMint: s.callIds.pnlByMint } : {}), markets: s.callIds.markets, prices: s.priceCallIds ?? [], accounts: s.callIds.accounts, solUsd: s.callIds.solUsd },
    emptyAccounts: { count: empty.length, lamports: empty.reduce((n, a) => n + a.lamports, 0) },
    rwa: s.rwa ?? {},
    bought: Object.fromEntries(
      rows.filter((r) => s.pnl[r.mint]).map((r) => {
        const e = s.pnl[r.mint];
        return [r.mint, { boughtAmount: e.boughtAmount ?? null, soldAmount: e.soldAmount ?? null, sells: e.sells }];
      }),
    ),
  };
}

/** What the agent keeps of a look for working the findings out again later: the largest holdings and hidden ones. */
export const KEPT_ROWS = 300;
export const KEPT_HIDDEN = 50;

/**
 * A look's parts, small enough to keep on any wallet: the KEPT_ROWS largest holdings, the KEPT_HIDDEN largest hidden
 * ones, and the bought amounts and market call ids of those only. The total stays the look's own (portfolio.valueUsd).
 */
export function compactLook<T extends Pick<FindingInput, "portfolio" | "rows" | "callIds" | "bought">>(look: T): T {
  const byValue = <R extends { valueUsd: number | null }>(xs: readonly R[]) => [...xs].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  const hidden = byValue(look.portfolio.hidden ?? []).slice(0, KEPT_HIDDEN);
  const hiddenMints = new Set(hidden.map((r) => r.mint));
  const rows = byValue(look.rows.filter((r) => !hiddenMints.has(r.mint)))
    .slice(0, KEPT_ROWS)
    .concat(look.rows.filter((r) => hiddenMints.has(r.mint)));
  const kept = new Set(rows.map((r) => r.mint));
  const only = <V>(m: Record<string, V> | undefined) => (m ? Object.fromEntries(Object.entries(m).filter(([k]) => kept.has(k))) : m);
  return {
    ...look,
    portfolio: { ...look.portfolio, ...(look.portfolio.hidden ? { hidden } : {}) },
    rows,
    callIds: { ...look.callIds, markets: only(look.callIds.markets) ?? {}, ...(look.callIds.pnlByMint ? { pnlByMint: only(look.callIds.pnlByMint) } : {}) },
    ...(look.bought ? { bought: only(look.bought) } : {}),
  };
}

/** The case file's lines that are context or nothing found, never a cause (verdict.ts judge, cause: false)... */
const NOT_CAUSES = new Set(["no_clear_cause", "in_the_news", "news_recent", "moved_alone", "sector_moved_more"]);
/** ...and the same lines by their words, for a saved card that kept its facts but not its codes. */
const NOT_CAUSE_TEXT = /^(no clear cause|nothing (in its|stood out|in what)|coingecko has \d|it moved alone|its sector moved further|tokens like it moved further|a small move|it moved with the)/i;

/**
 * A sharp move the watcher caught, from the run it woke: the move, about what it did to the holding in dollars at the
 * look's price, and the case file's leading cause (its first finding when that is a cause, else the first "also behind
 * the move"); with no cause, its first finding and cause false. `caseFile` is the run's insight candidate, or the card
 * made from it (facts only).
 */
export function caughtMoveOf(
  run: { id: string; event?: { mint: string; symbol?: string; changePct: number; windowMinutes: number } },
  at: string,
  caseFile: { facts: Fact[]; reasonCodes?: string[] } | undefined,
  valueUsd: number | null | undefined,
): CaughtItem | null {
  const e = run.event;
  if (!e) return null;
  const facts = caseFile?.facts ?? [];
  const primary = facts.find((f) => f.label === "what we found (our rules)");
  const primaryCode = (caseFile?.reasonCodes ?? []).find((c) => !/^moved_(up|down)_/.test(c));
  const primaryIsCause = !!primary && (primaryCode !== undefined ? !NOT_CAUSES.has(primaryCode) : !NOT_CAUSE_TEXT.test(String(primary.value).trim()));
  const also = facts.find((f) => f.label === "also behind the move (our rules)");
  const lead = primaryIsCause ? primary : also;
  const why = lead ?? primary;
  return {
    kind: "move",
    at,
    runId: run.id,
    mint: e.mint,
    symbol: cleanSymbol(e.symbol ?? null) ?? null,
    changePct: e.changePct,
    windowMinutes: e.windowMinutes,
    usd: finite(valueUsd) && e.changePct > -100 ? Math.round(moveUsd(valueUsd, e.changePct) * 100) / 100 : null,
    why: why ? String(why.value) : null,
    cause: !!lead,
  };
}

/** A check the agent ran on its own schedule, for the strip. */
export function caughtCheckOf(run: { id: string; startedAt: string; headline?: string; cardIds: string[] }): CaughtItem {
  return { kind: "check", at: run.startedAt, runId: run.id, headline: run.headline ?? "", cards: run.cardIds.length };
}

/** The strip keeps the sharp moves of the last CAUGHT_MOVE_DAYS (at most CAUGHT_MOVES) and the latest CAUGHT_CHECKS checks. */
export const CAUGHT_MOVES = 5;
export const CAUGHT_MOVE_DAYS = 7;
export const CAUGHT_CHECKS = 3;

/** The caught list with new items added: newest first, one per run, within the limits above. */
export function keepCaught(list: readonly CaughtItem[], add: readonly CaughtItem[], now: number): CaughtItem[] {
  const byRun = new Map<string, CaughtItem>();
  for (const c of [...add, ...list]) if (!byRun.has(`${c.kind}:${c.runId}`)) byRun.set(`${c.kind}:${c.runId}`, c);
  const all = [...byRun.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const moves = all.filter((c) => c.kind === "move" && now - Date.parse(c.at) <= CAUGHT_MOVE_DAYS * 86400_000).slice(0, CAUGHT_MOVES);
  const checks = all.filter((c) => c.kind === "check").slice(0, CAUGHT_CHECKS);
  return [...moves, ...checks].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
