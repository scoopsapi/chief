// The verdict rules of the "why did it move" case file, pure: the numbers the case file measured go in, the reasons
// come out. Kept apart from investigate.ts (which reads CoinGecko) so the page can re-apply them (whyFresh.ts) to say
// whether a saved answer still holds beside the move now.
import { formatUsd, formatUsdRule, ids, shortAddress } from "./detectors/format";
import type { Candidate } from "./types";

// ----------------------------------------------------------------------------------------------- our rules

/** A move at least this large (in its window) makes the card medium severity. */
export const LARGE_MOVE_PCT = 20;
/** One wallet selling (or buying) at least this share of the pool's volume in the window explains the move. */
export const ONE_WALLET_SHARE_PCT = 25;
/** Liquidity removed, net, of at least this share of the pool over 24 hours counts as liquidity pulled. */
export const LIQUIDITY_PULLED_PCT = 30;
/** Big sells at least this many times big buys, and at least MIN_PRESSURE_SHARE_PCT of the window's volume, dominate. */
export const PRESSURE_RATIO = 2;
export const MIN_PRESSURE_SHARE_PCT = 20;
/**
 * A sense of scale: one wallet's net trading, or the big trades' net, counts as a cause only when it is at least this
 * share of the money in the main pool (when CoinGecko gives the pool's size). Buying 1% of a simple pool's liquidity
 * moves its price by roughly 4%, so less than that cannot be what moved it. Our rule.
 */
export const MIN_CAUSE_POOL_PCT = 1;
/**
 * A token barely traded when its main pool saw some trades, but less than THIN_DAY_USD of trading in 24 hours, and that
 * was less than THIN_DAY_POOL_PCT of the money in the pool. "A few small trades were enough to move its price" is said
 * only when they could have: in a simple pool, buying 1% of its liquidity moves the price about SIMPLE_POOL_MOVE_PCT
 * (4%). Concentrated liquidity, or depth that sits away from the current price, can move further for the same money,
 * so we allow THIN_SLACK times that: the whole day's trading, all pushed one way, must reach the move at 8% per 1% of
 * the pool. No trades, no trading, or too little to reach the move: not this answer. Our rules.
 */
export const THIN_DAY_USD = 5_000;
export const THIN_DAY_POOL_PCT = 5;
export const SIMPLE_POOL_MOVE_PCT = 4;
export const THIN_SLACK = 2;
/** A sector explains a move when it moved the same way by at least this much and at least half as far as the token. */
export const SECTOR_MIN_PCT = 3;
/** A sector needs at least this many other tokens with a price change to be measured. */
export const SECTOR_MIN_TOKENS = 5;
/** Holder data for tokens younger than this is thin, so it is shown but never used as a signal. */
export const YOUNG_TOKEN_HOURS = 6;
/** News and insights count as recent within this many hours. */
export const NEWS_HOURS = 48;
/** A token whose holder count fell at least this much in 24 hours is losing holders. */
export const HOLDERS_FALLING_PCT = 5;
/**
 * Three causes from what the case file already reads, for the brand-new and frenzied tokens that used to get "no clear
 * cause" (the Dec 12 evaluation: 11 of the 20 unexplained day movers). Our rules:
 * - a new pool: its main pool opened under YOUNG_POOL_HOURS ago, so the day's move is most or all of its life. Only
 *   for a token with under YOUNG_POOL_MAX_HOLDERS holders (or none known): an old, widely held token whose busiest
 *   pool happens to be new (USDT's was, on Dec 12) is not new;
 * - heavy trading: a day's trading on its main pool at least HEAVY_TRADING_TIMES the money in that pool;
 * - holders piling in: holders up at least HOLDERS_GROWING_PCT in 24 hours, on a rise (never under a fall).
 * A new pool and heavy trading explain a big swing, not an ordinary day: only for a move of SWING_MIN_PCT or more.
 * Holders piling in needs a rise of MOVE_MIN_PCT or more, like a sector move.
 */
export const YOUNG_POOL_HOURS = 24;
export const YOUNG_POOL_MAX_HOLDERS = 10_000;
export const HEAVY_TRADING_TIMES = 10;
export const HOLDERS_GROWING_PCT = 10;
export const SWING_MIN_PCT = 10;
export const MOVE_MIN_PCT = 3;

/** "+18%", "−3.1%", "−0.04%", "0%": signed with a real minus sign (U+2212), one decimal under 10, two under 1. */
export function formatPct(v: number, signed = true): string {
  const a = Math.abs(v);
  const r = a < 1 ? Math.round(v * 100) / 100 : a < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  if (r === 0) return "0%";
  return `${r < 0 ? "−" : signed ? "+" : ""}${Math.abs(r)}%`;
}
export const plainPct = (v: number) => formatPct(v, false);

/** Big dollar figures without cents: "$15,156,948", "$357,034"; under $1,000 as usual ("$61.20"). */
export const roundUsd = (usd: number) => (usd >= 1000 ? formatUsdRule(Math.round(usd)) : formatUsd(usd));

/** "less than an hour", "about 1 hour", "about 14 hours". */
export function ageWords(hours: number): string {
  if (hours < 1) return "less than an hour";
  const h = Math.round(hours);
  return `about ${h} hour${h === 1 ? "" : "s"}`;
}

export function windowWords(minutes: number): string {
  if (minutes % 1440 === 0 && minutes >= 1440) return minutes === 1440 ? "24 hours" : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

// ----------------------------------------------------------------------------------------------- the verdict

/** What the sections measured, in numbers only: the input to the verdict rules. */
export type Evidence = {
  movePct: number | null; // the token's move in the window the verdict judges
  windowMinutes: number;
  moveCallIds: string[];
  topSeller: { wallet: string; sharePct: number; callIds: string[]; usd?: number } | null; // its net selling, as a share of the pool's window volume (and in dollars)
  topBuyer: { wallet: string; sharePct: number; callIds: string[]; usd?: number } | null; // its net buying, likewise
  bigSellsUsd: number | null;
  bigBuysUsd: number | null;
  biggestSellUsd?: number | null; // the biggest single sell and buy in the window
  biggestBuyUsd?: number | null;
  windowVolumeUsd: number | null;
  poolUsd?: number | null; // the money in the main pool now (its liquidity)
  dayVolumeUsd?: number | null; // traded on the main pool in 24 hours
  tradesInWindow?: number | null; // trades read in the window (null: trades unknown)
  poolCallIds?: string[];
  /** What a "nothing stood out" sentence would rest on but was NOT read: a call that failed, timed out or was skipped by
   * the call budget (an answer of "nothing there", or a call that does not apply to this token, is read). Fixed keys
   * only. judge never reads it; a holding's why gates its sentences on it (whyFresh.ts answerAt). */
  unread?: UnreadPart[];
  tradeCallIds: string[];
  sector: { name: string; changePct: number; tokens: number; callIds: string[] } | null;
  liquidityRemovedPct: number | null; // net, of the pool 24 hours ago (estimated)
  liquidityCallIds: string[];
  news48h: number; // CoinGecko news and insights in the last 48 hours
  newsCallIds: string[];
  newsTop?: { title: string; source: string } | null; // the latest headline, when there is one
  holdersChange24hPct: number | null; // only for tokens old enough to have holder data
  holderCallIds: string[];
  poolAgeHours?: number | null; // how long ago its main pool opened (absent in looks saved before Dec 12)
  holderCount?: number | null; // its holders now, when CoinGecko gives a count
};

/** info: the token's details; trades: its main pool and its trades; holders; news: news and insights about its coin;
 * sector: its category's pools; liquidity: its pool's liquidity events (where CoinGecko tracks them); coin: the coin a
 * wrapped copy stands for, not identified; comparison: that coin's, or a tokenized stock's other versions', day move. */
export type UnreadPart = "info" | "trades" | "holders" | "news" | "sector" | "liquidity" | "coin" | "comparison";

/** The same numbers with nothing but numbers (call ids, wallets and names emptied): what a holding's why saves so the
 * verdict can be judged again at another move (whyFresh.ts answerAt). */
export function bareEvidence(e: Evidence): Evidence {
  const bare = <T extends { callIds: string[] }>(x: T | null) => (x ? { ...x, callIds: [] } : null);
  return {
    ...e,
    moveCallIds: [],
    tradeCallIds: [],
    liquidityCallIds: [],
    newsCallIds: [],
    holderCallIds: [],
    poolCallIds: [],
    topSeller: e.topSeller ? { ...bare(e.topSeller)!, wallet: "" } : null,
    topBuyer: e.topBuyer ? { ...bare(e.topBuyer)!, wallet: "" } : null,
    sector: e.sector ? { ...bare(e.sector)!, name: "" } : null,
    newsTop: e.newsTop ? { title: "", source: "" } : null,
  };
}

export type Verdict = { code: string; text: string; callIds: string[]; cause: boolean };

/**
 * Our rules, in order of strength. Causes: liquidity pulled; the token barely trading (then its few small trades are the
 * answer, and no single wallet or side of the trades is named as a cause on its own); one wallet behind the move (net of
 * its trades the other way, and big enough against the pool); a sector move (same way, between half and twice as far);
 * big trades on one side (big enough against the pool); losing holders; a brand-new pool; holders piling in; trading
 * very heavily (the last three only for a big enough move). Context: news in the last 48 hours, the token
 * moving alone, its sector moving much further. With no cause: "no clear cause found".
 */
export function judge(e: Evidence): { verdicts: Verdict[]; severity: Candidate["severity"] } {
  const v: Verdict[] = [];
  const m = e.movePct;
  const down = m !== null && m < 0;
  const up = m !== null && m > 0;
  const win = windowWords(e.windowMinutes);
  const pool = e.poolUsd ?? null;
  const dayVol = e.dayVolumeUsd ?? null;
  // Big enough to matter: at least MIN_CAUSE_POOL_PCT of the pool (unknown pool size: judged on volume shares alone).
  const sizeable = (usd: number | undefined) => pool === null || pool <= 0 || usd === undefined || (usd / pool) * 100 >= MIN_CAUSE_POOL_PCT;
  // Barely traded: then the trades are the answer as one sentence, never one small wallet "behind" the move. Only with
  // trades seen, and only when the day's trading could have moved the price this far (THIN_SLACK, above).
  const thin =
    m !== null &&
    m !== 0 &&
    pool !== null &&
    pool > 0 &&
    dayVol !== null &&
    dayVol > 0 &&
    (e.tradesInWindow ?? 0) > 0 &&
    dayVol < THIN_DAY_USD &&
    (dayVol / pool) * 100 < THIN_DAY_POOL_PCT &&
    (dayVol / pool) * 100 * SIMPLE_POOL_MOVE_PCT * THIN_SLACK >= Math.abs(m);
  if (e.liquidityRemovedPct !== null && e.liquidityRemovedPct >= LIQUIDITY_PULLED_PCT) {
    v.push({ code: "liquidity_pulled", text: `money was pulled out of its market: about ${plainPct(e.liquidityRemovedPct)} of the money in its main trading pool was removed in 24 hours`, callIds: e.liquidityCallIds, cause: true });
  }
  if (thin && pool !== null && dayVol !== null) {
    const biggest = down ? e.biggestSellUsd : e.biggestBuyUsd;
    const big = typeof biggest === "number" && biggest > 0 ? ` (the biggest ${formatUsd(biggest)})` : "";
    v.push({
      code: "thin_trading",
      text: `it barely traded: only ${formatUsd(dayVol)} changed hands in 24 hours, against ${formatUsd(pool)} in its main trading pool (where it's bought and sold), so a few small trades${big} were enough to move its price`,
      callIds: ids(e.poolCallIds, e.tradeCallIds, e.moveCallIds),
      cause: true,
    });
  }
  const usdWords = (usd: number | undefined) => (usd !== undefined && usd > 0 ? `${formatUsd(usd)} net, ` : "");
  if (!thin && down && e.topSeller && e.topSeller.sharePct >= ONE_WALLET_SHARE_PCT && sizeable(e.topSeller.usd)) {
    v.push({ code: "one_wallet_sold", text: `one wallet (${shortAddress(e.topSeller.wallet)}) sold ${usdWords(e.topSeller.usd)}${plainPct(e.topSeller.sharePct)} of the trading on its main market in ${win}`, callIds: e.topSeller.callIds, cause: true });
  }
  if (!thin && up && e.topBuyer && e.topBuyer.sharePct >= ONE_WALLET_SHARE_PCT && sizeable(e.topBuyer.usd)) {
    v.push({ code: "one_wallet_bought", text: `one wallet (${shortAddress(e.topBuyer.wallet)}) bought ${usdWords(e.topBuyer.usd)}${plainPct(e.topBuyer.sharePct)} of the trading on its main market in ${win}`, callIds: e.topBuyer.callIds, cause: true });
  }
  if (m !== null && e.sector && Math.abs(m) >= SECTOR_MIN_PCT) {
    const s = e.sector.changePct;
    const sameWay = Math.sign(s) === Math.sign(m);
    const [as, am] = [Math.abs(s), Math.abs(m)];
    const sectorCalls = ids(e.sector.callIds, e.moveCallIds);
    if (sameWay && as >= SECTOR_MIN_PCT && as >= am / 2 && as <= am * 2) {
      v.push({ code: "sector_move", text: `it moved with tokens like it: CoinGecko's ${e.sector.name} category ${s > 0 ? "rose" : "fell"} ${plainPct(as)} in ${win}`, callIds: sectorCalls, cause: true });
    } else if (sameWay && as > am * 2) {
      v.push({ code: "sector_moved_more", text: `tokens like it moved further: CoinGecko's ${e.sector.name} category ${s > 0 ? "rose" : "fell"} ${plainPct(as)} in ${win}`, callIds: sectorCalls, cause: false });
    } else if (!sameWay || as < am / 4) {
      v.push({ code: "moved_alone", text: `it moved alone: CoinGecko's ${e.sector.name} category moved ${formatPct(s)} in ${win}`, callIds: sectorCalls, cause: false });
    }
  }
  const vol = e.windowVolumeUsd;
  if (e.bigSellsUsd !== null && e.bigBuysUsd !== null && vol && vol > 0) {
    const sells = e.bigSellsUsd;
    const buys = e.bigBuysUsd;
    if (!thin && down && sells >= PRESSURE_RATIO * buys && (sells / vol) * 100 >= MIN_PRESSURE_SHARE_PCT && sizeable(sells - buys)) {
      v.push({ code: "big_sells_dominate", text: `big sells outweighed big buys: ${formatUsd(sells)} sold against ${formatUsd(buys)} bought in ${win}`, callIds: e.tradeCallIds, cause: true });
    }
    if (!thin && up && buys >= PRESSURE_RATIO * sells && (buys / vol) * 100 >= MIN_PRESSURE_SHARE_PCT && sizeable(buys - sells)) {
      v.push({ code: "big_buys_dominate", text: `big buys outweighed big sells: ${formatUsd(buys)} bought against ${formatUsd(sells)} sold in ${win}`, callIds: e.tradeCallIds, cause: true });
    }
  }
  if (down && e.holdersChange24hPct !== null && e.holdersChange24hPct <= -HOLDERS_FALLING_PCT) {
    v.push({ code: "holders_falling", text: `holders are leaving: ${plainPct(-e.holdersChange24hPct)} fewer wallets hold it than 24 hours ago`, callIds: e.holderCallIds, cause: true });
  }
  // The new pool, holders piling in, heavy trading (YOUNG_POOL_HOURS and the rest, above).
  const age = e.poolAgeHours ?? null;
  const am = m === null ? 0 : Math.abs(m);
  if (age !== null && age >= 0 && age < YOUNG_POOL_HOURS && am >= SWING_MIN_PCT && (e.holderCount ?? 0) < YOUNG_POOL_MAX_HOLDERS) {
    v.push({ code: "young_pool", text: `its market is brand new: its main trading pool opened ${ageWords(age)} ago, and prices in a market that new swing hard`, callIds: ids(e.poolCallIds, e.moveCallIds), cause: true });
  }
  if (up && am >= MOVE_MIN_PCT && e.holdersChange24hPct !== null && e.holdersChange24hPct >= HOLDERS_GROWING_PCT) {
    v.push({ code: "holders_growing", text: `new holders are piling in: ${plainPct(e.holdersChange24hPct)} more wallets hold it than 24 hours ago`, callIds: e.holderCallIds, cause: true });
  }
  if (am >= SWING_MIN_PCT && pool !== null && pool > 0 && dayVol !== null && dayVol / pool >= HEAVY_TRADING_TIMES) {
    v.push({
      code: "heavy_trading",
      text: `it is trading very heavily: ${roundUsd(dayVol)} changed hands in 24 hours, ${Math.round(dayVol / pool)} times the ${roundUsd(pool)} in its main trading pool (where it's bought and sold)`,
      callIds: ids(e.poolCallIds, e.moveCallIds),
      cause: true,
    });
  }
  if (e.news48h > 0) {
    v.push({ code: "news_recent", text: `CoinGecko has ${e.news48h} news item${e.news48h === 1 ? "" : "s"} about it from the last ${NEWS_HOURS} hours`, callIds: e.newsCallIds, cause: false });
  }
  if (!v.some((x) => x.cause)) {
    const all = ids(e.moveCallIds, e.tradeCallIds, e.sector?.callIds, e.liquidityCallIds, e.newsCallIds, e.holderCallIds);
    if (e.newsTop && m !== null && Math.abs(m) >= MOVE_MIN_PCT) {
      // Nothing on chain explains it, but there is fresh news: lead with the headline (news, not proof). Only for a move
      // of MOVE_MIN_PCT or more: a headline is never put under a small day (Dec 12).
      const n = v.findIndex((x) => x.code === "news_recent");
      if (n >= 0) v.splice(n, 1);
      v.unshift({ code: "in_the_news", text: `nothing in its trades, holders or sector explains it, but it is in the news: "${e.newsTop.title}" (${e.newsTop.source})`, callIds: e.newsCallIds.length ? e.newsCallIds : all, cause: false });
    } else v.unshift({ code: "no_clear_cause", text: "no clear cause found", callIds: all, cause: false });
  }
  const codes = new Set(v.map((x) => x.code));
  const severity: Candidate["severity"] =
    codes.has("liquidity_pulled") || codes.has("one_wallet_sold") || codes.has("big_sells_dominate")
      ? "high"
      : m !== null && Math.abs(m) >= LARGE_MOVE_PCT
        ? "medium"
        : "low";
  return { verdicts: v, severity };
}
