// Sample "Why it moved" answers for mock mode (?mock=1): one per sample holding (mockPortfolio in data.ts), so tapping
// "Why it moved" shows an answer at once (the page never asks the server in mock mode). Every answer is decided by the
// real rules from made-up numbers: judge (verdict.ts) gives the reasons, whyLead and answerAt (whyFresh.ts) the answer,
// and the sentences are why.ts's own (the quiet line, the lead cause, the causes under it, the headline). The lines under
// "What Chief checked" use investigate.ts's sentence templates and its rules for them (the trade floor, the 300-trade
// note, a holders line from the token's details alone); that file reads CoinGecko, so it stays out of the page. The
// real lines name a token "SYM (abcd…wxyz)", which the page shortens to "SYM" (tidyMints): here it is "SYM" already.
// The figures agree with what the sample already says about each token (the holdings, the cards, the findings and
// "Chief caught this"). The one headline is the one MOSSY's sample case file already carries.
import type { HoldingWhy, WhyBasis } from "../../core/types";
import { formatUsd, shortAddress } from "../../core/detectors/format";
import { bareEvidence, formatPct, judge, NEWS_HOURS, plainPct, type Evidence, type UnreadPart } from "../../core/verdict";
import { answerAt, WHY_NEWS_MIN_PCT, WHY_QUIET, WHY_QUIET_UNREAD, WHY_QUIET_WITH_NEWS, WHY_VERSION, whyLead } from "../../core/whyFresh";
import { KELPY_MINT, MOSSY, PIXL_MINT, TSLAX_MINT } from "./features";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const POPCAT_MINT = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
/** The wallet "Chief caught this" names for MOSSY's jump (EkQu…ma5S); made up. */
const MOSSY_BUYER = "EkQuMockBuyer1111111111111111111111111ma5S";
/** Calls every sample run has (data.ts scriptFor): the prices and pools read. */
const CALLS = ["cg-2", "cg-6"];

/** investigate.ts's timeWords: "Dec 15, 18:04 UTC". */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const timeWords = (ms: number) => {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
};

/** investigate.ts's trade floor: trades under 0.1% of the window's volume are not read (none under $1). */
export const tradeFloor = (dayVol: number) => (dayVol > 0 ? Math.floor(dayVol / 1000) : 0);
/** CoinGecko's trades page holds at most this many; a full page did not reach the start of the day here. */
export const TRADES_PAGE = 300;

/** What one sample look read, in the numbers investigate.ts would have measured. */
type Look = {
  mint: string;
  symbol: string;
  changePct: number;
  /** Trades over the floor in the day: how many, from how many wallets, the dollars each way, the biggest each way. */
  trades: { n: number; wallets: number; sold: number; bought: number; bigSell: [number, string]; bigBuy: [number, string] };
  /** The holder chart did not answer ("unread"); the token's details still give the top 10's share. */
  holders: { count: number; ch24: number; top10: number } | { unread: true; top10: number };
  /** No CoinGecko coin page: no news to read. Otherwise the items in the last 48 hours, and the latest headline. */
  news: "no_coin_page" | { n: number; latest?: { title: string; source: string } };
  sector: "no_category" | { name: string; tokens: number; ch: number };
  pool: { usd: number | null; dayVol: number; added?: number; removed?: number };
  /** The wallet that bought the most, net, when the sample names one; otherwise the biggest single buy's wallet. */
  topBuyer?: { wallet: string; sharePct: number; usd: number };
  other?: WhyBasis["other"];
};

const unreadHolders = (h: Look["holders"]): h is { unread: true; top10: number } => "unread" in h;
/** A wallet's net trading as investigate.ts measures it: its share of the day's volume on the main pool. */
const side = (usd: number, wallet: string, dayVol: number) => ({ wallet, usd, sharePct: Math.min(100, (usd / dayVol) * 100) });

function evidenceOf(l: Look): Evidence {
  const unread: UnreadPart[] = unreadHolders(l.holders) ? ["holders"] : [];
  const before = l.pool.usd !== null && l.pool.removed !== undefined ? l.pool.usd + l.pool.removed - (l.pool.added ?? 0) : null;
  const pulled = before !== null && before > 0 && (l.pool.removed ?? 0) > (l.pool.added ?? 0) ? Math.min(100, (((l.pool.removed ?? 0) - (l.pool.added ?? 0)) / before) * 100) : null;
  const news = l.news === "no_coin_page" ? null : l.news;
  return {
    movePct: l.changePct,
    windowMinutes: 1440,
    moveCallIds: CALLS,
    topSeller: { ...side(l.trades.bigSell[0], l.trades.bigSell[1], l.pool.dayVol), callIds: CALLS },
    topBuyer: { ...(l.topBuyer ?? side(l.trades.bigBuy[0], l.trades.bigBuy[1], l.pool.dayVol)), callIds: CALLS },
    bigSellsUsd: l.trades.sold,
    bigBuysUsd: l.trades.bought,
    biggestSellUsd: l.trades.bigSell[0],
    biggestBuyUsd: l.trades.bigBuy[0],
    windowVolumeUsd: l.pool.dayVol,
    poolUsd: l.pool.usd,
    dayVolumeUsd: l.pool.dayVol,
    tradesInWindow: l.trades.n,
    poolCallIds: CALLS,
    tradeCallIds: CALLS,
    sector: l.sector === "no_category" ? null : { name: l.sector.name, changePct: l.sector.ch, tokens: l.sector.tokens, callIds: CALLS },
    liquidityRemovedPct: pulled,
    liquidityCallIds: pulled !== null ? CALLS : [],
    news48h: news?.n ?? 0,
    newsCallIds: news ? CALLS : [],
    newsTop: news?.latest ?? null,
    holdersChange24hPct: unreadHolders(l.holders) ? null : l.holders.ch24,
    holderCallIds: unreadHolders(l.holders) ? [] : CALLS,
    holderCount: unreadHolders(l.holders) ? null : l.holders.count,
    ...(unread.length ? { unread } : {}),
  };
}

/** "What Chief checked", in investigate.ts's sentences, in its order (the move itself is left out, as why.ts does). */
function checkedOf(l: Look, end: number): HoldingWhy["checked"] {
  const s = l.symbol;
  const t = l.trades;
  const net = t.bought - t.sold;
  const floor = tradeFloor(l.pool.dayVol);
  const floorWords = floor >= 1 ? ` over ${formatUsd(floor)}` : "";
  const trades = [
    `${t.n} trade${t.n === 1 ? "" : "s"}${floorWords} on its main pool in the 24 hours before ${timeWords(end)}, from ${t.wallets} wallet${t.wallets === 1 ? "" : "s"}: ${formatUsd(t.sold)} sold, ${formatUsd(t.bought)} bought (net ${net >= 0 ? "buying" : "selling"} ${formatUsd(Math.abs(net))}).`,
    `Biggest sell ${formatUsd(t.bigSell[0])} by ${shortAddress(t.bigSell[1])}.`,
    `Biggest buy ${formatUsd(t.bigBuy[0])} by ${shortAddress(t.bigBuy[1])}.`,
    t.n >= TRADES_PAGE ? "CoinGecko's 300-trade page did not reach the start of the window, so these are the latest trades only." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const h = l.holders;
  // With no holder chart, the token's details alone give the line (investigate.ts: "ok" with any fact).
  const holders: HoldingWhy["checked"][number] = unreadHolders(h)
    ? { title: "Holders", finding: `Top 10 hold ${plainPct(h.top10)}.`, status: "ok" }
    : { title: "Holders", finding: `${h.count.toLocaleString("en-US")} holders; ${formatPct(h.ch24)} in 24 hours; top 10 hold ${plainPct(h.top10)}.`, status: "ok" };
  const news: HoldingWhy["checked"][number] =
    l.news === "no_coin_page"
      ? { title: "News", finding: `${s} has no CoinGecko coin page, so there is no CoinGecko news or insight about it.`, status: "no_data" }
      : {
          title: "News",
          finding:
            l.news.n === 0 || !l.news.latest
              ? `No CoinGecko news or insights about ${s} in the last ${NEWS_HOURS} hours.`
              : `${l.news.n} CoinGecko item${l.news.n === 1 ? "" : "s"} about ${s} in the last ${NEWS_HOURS} hours, latest: "${l.news.latest.title}".`,
          status: "ok",
        };
  const sector: HoldingWhy["checked"][number] =
    l.sector === "no_category"
      ? { title: "Its sector", finding: `CoinGecko lists no category for ${s}.`, status: "no_data" }
      : { title: "Its sector", finding: `The ${l.sector.name} sector's ${l.sector.tokens} busiest Solana tokens moved ${formatPct(l.sector.ch)} (median) in 24 hours while ${s} moved ${formatPct(l.changePct)}.`, status: "ok" };
  const p = l.pool;
  const parts = [...(p.usd !== null ? [`Its main pool holds ${formatUsd(p.usd)}`] : []), `${formatUsd(p.dayVol)} traded in 24 hours`];
  if (p.removed !== undefined) {
    const added = p.added ?? 0;
    const before = p.usd !== null ? p.usd + p.removed - added : null;
    if (before !== null && before > 0 && p.removed > added) parts.push(`net ${formatUsd(p.removed - added)} of liquidity removed in 24 hours, about ${plainPct(Math.min(100, ((p.removed - added) / before) * 100))} of the pool`);
    else parts.push(`${formatUsd(added)} added and ${formatUsd(p.removed)} removed in 24 hours`);
  }
  const note = p.removed === undefined ? " CoinGecko tracks liquidity changes only for PumpSwap and Meteora DAMM v2 pools, so the change over 24 hours is unknown." : "";
  return [
    { title: "Recent trades", finding: trades, status: "ok" },
    holders,
    news,
    sector,
    { title: "Liquidity", finding: `${parts.join("; ")}.${note}`, status: "ok" },
  ];
}

/** One answer, as why.ts explainHolding composes it from the case file's verdicts (no coin or stock comparison here
 * names an answer: TSLAx's versions moved too little, so it gets the small-move answer). */
function answer(l: Look, sol: number, at: number): HoldingWhy {
  const evidence = evidenceOf(l);
  const sentence = (t: string) => (t ? t[0]!.toUpperCase() + t.slice(1) : t);
  const { lead, rest } = whyLead(judge(evidence).verdicts);
  const own = l.changePct;
  const leadCause = lead.cause ? sentence(lead.text) : null;
  const causes = rest.filter((x) => x.cause).map((x) => sentence(x.text));
  const context = rest.filter((x) => !x.cause && x.code !== "in_the_news" && x.code !== "news_recent").map((x) => sentence(x.text));
  const unread = new Set(evidence.unread ?? []);
  const headline = Math.abs(own) >= WHY_NEWS_MIN_PCT && evidence.newsTop && !unread.has("news") ? `In the news: "${evidence.newsTop.title}" (${evidence.newsTop.source})` : null;
  const quietLine = ["trades", "holders", "news", "sector"].some((p) => unread.has(p as UnreadPart)) ? WHY_QUIET_UNREAD : headline ? WHY_QUIET_WITH_NEWS : WHY_QUIET;
  const b = { evidence, ...(l.other ? { other: l.other } : {}), sol, isSol: l.mint === SOL_MINT };
  return {
    v: WHY_VERSION,
    mint: l.mint,
    symbol: l.symbol,
    at: new Date(at).toISOString(),
    windowMinutes: 1440,
    changePct: own,
    verdict: leadCause ?? quietLine,
    also: (leadCause ? [...causes, ...(headline ? [headline] : []), ...context] : headline ? [headline] : []).slice(0, 3),
    checked: checkedOf(l, at),
    callIds: CALLS,
    basis: { ...b, evidence: bareEvidence(evidence), answer: answerAt(own, { ...b, evidence: bareEvidence(evidence) }) },
  };
}

/** The made-up numbers behind each sample holding's answer. Same holdings and moves in every scenario (mockPortfolio).
 * Every trade counted is over the floor (tradeFloor), so count times floor is at most sold plus bought, which is at
 * most the day's volume; a full page of 300 is the latest trades only. */
const W1 = "7xKpMockWa11et111111111111111111111111Qz3d";
const W2 = "9RtvMockWa11et111111111111111111111111bH7k";
const W3 = "4hGcMockWa11et111111111111111111111111Lw2s";
function looks(): Look[] {
  const meme = { name: "Meme", tokens: 40, ch: 4.2 }; // MOSSY's case file: meme tokens +4.2% today
  return [
    // SOL itself, −2.1%: a small move for one day.
    { mint: SOL_MINT, symbol: "SOL", changePct: -2.1, trades: { n: 300, wallets: 187, sold: 31_846_210.4, bought: 29_612_884.75, bigSell: [1_418_652.3, W1], bigBuy: [1_276_430.85, W2] }, holders: { count: 9_412_000, ch24: 0.1, top10: 21 }, news: { n: 0 }, sector: { name: "Layer 1 (L1)", tokens: 12, ch: -1.8 }, pool: { usd: 24_600_000, dayVol: 188_000_000 } },
    // JUP, +1.4%: small (the approval example caught a −12% hour 5 hours earlier).
    { mint: JUP_MINT, symbol: "JUP", changePct: 1.4, trades: { n: 300, wallets: 142, sold: 812_437.6, bought: 846_912.35, bigSell: [18_642.9, W3], bigBuy: [22_317.45, W1] }, holders: { count: 812_000, ch24: 0.2, top10: 64 }, news: { n: 0 }, sector: { name: "Decentralized Exchange (DEX)", tokens: 18, ch: 0.9 }, pool: { usd: 6_150_000, dayVol: 4_920_000 } },
    // BONK, +3.2%: no cause of its own, but meme tokens rose 4.2% (the same figure MOSSY's case file has), so the
    // rules name its sector.
    { mint: BONK_MINT, symbol: "BONK", changePct: 3.2, trades: { n: 300, wallets: 166, sold: 548_216.85, bought: 601_734.2, bigSell: [14_918.4, W2], bigBuy: [17_486.75, W3] }, holders: { count: 948_000, ch24: 0.3, top10: 38 }, news: { n: 0 }, sector: meme, pool: { usd: 8_400_000, dayVol: 3_610_000 } },
    // MOSSY, +23.4%: the one wallet "Chief caught this" names, $1,648 net, 58% of the day's trading; well ahead of its
    // sector; the one headline its case file has.
    {
      mint: MOSSY.mint,
      symbol: "MOSSY",
      changePct: 23.4,
      trades: { n: 41, wallets: 17, sold: 593.27, bought: 2_231.4, bigSell: [184.36, W1], bigBuy: [938.52, MOSSY_BUYER] },
      topBuyer: { wallet: MOSSY_BUYER, sharePct: 58, usd: 1_648 },
      holders: { count: 2_316, ch24: 4.1, top10: 38 },
      news: { n: 1, latest: { title: "Mossy Coin adds a second Solana launchpad listing", source: "CoinGecko" } },
      sector: meme,
      // The pool's size is left out of what the rule judges: with its case file's $412k, $1,648 is under 1% of the pool.
      pool: { usd: null, dayVol: 2_841 },
    },
    // WIF, −4.8%: the dusty example's thin market (all its pools together hold $2,163).
    { mint: WIF_MINT, symbol: "WIF", changePct: -4.8, trades: { n: 6, wallets: 5, sold: 57.12, bought: 11.28, bigSell: [21.85, W2], bigBuy: [6.4, W1] }, holders: { count: 1_208, ch24: -0.4, top10: 61 }, news: { n: 0 }, sector: meme, pool: { usd: 2_163, dayVol: 68.4 } },
    // KELPY, −31%: its main market lost 46% of its money in 24 hours (the exit card and its case file), sellers led,
    // the holder chart did not answer (its case file) and its details give the top 10's 71% (the exit card); no coin
    // page and no category.
    {
      mint: KELPY_MINT,
      symbol: "KELPY",
      changePct: -31,
      trades: { n: 300, wallets: 64, sold: 9_238.6, bought: 2_196.35, bigSell: [1_312.4, W2], bigBuy: [238.75, W1] },
      holders: { unread: true, top10: 71 },
      news: "no_coin_page",
      sector: "no_category",
      pool: { usd: 54_600, dayVol: 14_300, added: 0, removed: 46_500 },
    },
    // POPCAT, −1.2%: small.
    { mint: POPCAT_MINT, symbol: "POPCAT", changePct: -1.2, trades: { n: 300, wallets: 121, sold: 214_318.4, bought: 198_627.9, bigSell: [9_871.25, W3], bigBuy: [8_642.6, W2] }, holders: { count: 61_200, ch24: 0.1, top10: 44 }, news: { n: 0 }, sector: meme, pool: { usd: 1_940_000, dayVol: 1_120_000 } },
    // PIXL, −6.0%: nothing stood out.
    { mint: PIXL_MINT, symbol: "PIXL", changePct: -6, trades: { n: 37, wallets: 21, sold: 1_418.65, bought: 1_163.2, bigSell: [212.4, W1], bigBuy: [187.95, W2] }, holders: { count: 3_904, ch24: -0.6, top10: 47 }, news: "no_coin_page", sector: "no_category", pool: { usd: 88_200, dayVol: 6_480 } },
    // TSLAx, +0.3%: a tokenized stock whose other versions moved +0.4% (the middle): too little to name, so small.
    { mint: TSLAX_MINT, symbol: "TSLAx", changePct: 0.3, trades: { n: 58, wallets: 23, sold: 4_118.4, bought: 4_607.25, bigSell: [612.35, W3], bigBuy: [708.9, W1] }, holders: { count: 7_310, ch24: 0.2, top10: 52 }, news: { n: 0 }, sector: { name: "Tokenized Stock", tokens: 9, ch: 0.4 }, pool: { usd: 1_260_000, dayVol: 48_300 }, other: { kind: "stock", pct: 0.4 } },
  ];
}

/** Every sample holding's answer, by mint, from a look made `at` (SOL's own 24-hour move is the market's). */
export function mockWhys(at: number): Record<string, HoldingWhy> {
  const all = looks();
  const sol = all.find((l) => l.mint === SOL_MINT)!.changePct;
  return Object.fromEntries(all.map((l) => [l.mint, answer(l, sol, at)]));
}
