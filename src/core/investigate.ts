// The "why did it move" case file. When one of the person's tokens moves (or on a scheduled look), code asks CoinGecko a
// fixed set of questions about it, at most MAX_CALLS requests in all: the token's own move, recent big trades on its
// main pool, its holders, news, how its sector did, and its main pool's liquidity. Each section soft-fails on its own to
// "no_data" or "error" with a plain finding; nothing here throws. Code then decides a verdict by the rules below
// (`judge`), and every number lands in a Fact tied to the calls behind it, so Claude only words what code found.
//
// Endpoints (CoinGecko Pro API, docs.coingecko.com):
//   /onchain/networks/solana/tokens/{address}/info            categories, coin id, top-10 share, holder count
//   /onchain/networks/solana/pools/{pool}                      price change m5..h24, volume, traders, reserve, dex
//     (or /onchain/networks/solana/tokens/{address}/pools when the snapshot names no top pool: same pool fields)
//   /onchain/networks/solana/tokens/{address}/holders_chart    holder count history (days=7: every snapshot)
//   /onchain/networks/solana/pools/{pool}/trades               up to 300 trades from the last 24 h, `token` = our mint
//   /news, /insights                                           CoinGecko news and coin insights, by coin id
//   /onchain/categories/{id}/pools                             the sector's busiest pools and their price changes
//   /onchain/networks/solana/pools/{pool}/liquidity_events     adds and removals (PumpSwap and Meteora DAMM v2 only)
import { CallError, type CallRecord } from "./calls";
import type { CoinGecko, NewsItem } from "./cg";
import { cleanSymbol, FactList, formatUsd, ids, shortAddress } from "./detectors/format";
import { cleanName, cleanQuote, cleanText } from "./sanitize";
import type { Candidate, CaseFile, Fact, WalletSnapshot } from "./types";

// ----------------------------------------------------------------------------------------------- our rules

/** The most CoinGecko requests one investigation may make (cache hits count too). */
export const MAX_CALLS = 8;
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

// Launchpads and other "where it was made" tags: not a sector a token moves with.
const NOT_A_SECTOR = /(-launchpad$|^pump-fun$|^sun-pump$|^timefun$|^spore-fun$|^clanker-world$|^clawpump$|^zora-|^pumpfun-|^cto$|^presale$|^livestream$|^spl22$|^long-launchpad$|^virtuals-protocol$|^the-bags-hackathon$)/;
// Dexes whose liquidity events CoinGecko tracks on Solana (docs: PumpSwap and Meteora DAMM v2). "pumpswap" was seen live
// on Dec 3; the Meteora DAMM v2 id is our reading of the docs and unverified.
const LIQUIDITY_EVENT_DEXES = new Set(["pumpswap", "meteora-damm-v2"]);

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** CoinGecko ids of wrapped or bridged copies of a coin on Solana. Our reading of CoinGecko's naming. */
const WRAPPED = /(^wrapped-|bridged|wormhole|portal|allbridge|omnibridge|sollet)/;
const SLUG = /^[a-z0-9][a-z0-9._-]{0,80}$/;

const words = (t: string) => ` ${t.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim()} `;
/** Whether a coin found by symbol is surely the one a wrapped or bridged copy stands for: the coin's id or name, as
 * whole words of three letters or more, appears in the copy's own id or name. */
export function sameCoin(coin: { coinId: string; name: string }, own: string[]): boolean {
  const hay = own.map(words).join(" ");
  return [words(coin.coinId), words(coin.name)].some((n) => n.trim().length >= 3 && hay.includes(n));
}

// ----------------------------------------------------------------------------------------------- types

export type InvestigateInput = { mint: string; snapshot: WalletSnapshot; trigger: CaseFile["trigger"] };
export type InvestigateDeps = { cg: CoinGecko; now?: () => Date; maxCalls?: number };

type Section = CaseFile["sections"][number];
type SectionId = Section["id"];
type Win = "m5" | "m15" | "m30" | "h1" | "h6" | "h24";
const WINDOWS: { key: Win; minutes: number }[] = [
  { key: "m5", minutes: 5 },
  { key: "m15", minutes: 15 },
  { key: "m30", minutes: 30 },
  { key: "h1", minutes: 60 },
  { key: "h6", minutes: 360 },
  { key: "h24", minutes: 1440 },
];

type Num = number | null;
const num = (v: unknown): Num => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** The outcome of one read: the data and its call, or why there is none. Never throws. */
type Read<T> = { ok: true; data: T; call: CallRecord } | { ok: false; why: "not_found" | "error" | "skipped"; call?: CallRecord };

// ----------------------------------------------------------------------------------------------- parsers (pure)

export type PoolView = {
  address: string;
  name: string;
  dex: string | null;
  createdAt: string | null;
  orientation: "base" | "quote" | "other"; // where our token sits in the pool
  priceUsd: Num; // our token's price
  change: Partial<Record<Win, number>>; // our token's price change, already inverted when it is the quote token
  volume: Partial<Record<Win, number>>;
  traders: Partial<Record<Win, number>>; // unique traders
  reserveUsd: Num;
};

export function parsePool(body: unknown, mint: string): PoolView | null {
  const raw = obj(body).data;
  const d = obj(Array.isArray(raw) ? raw[0] : raw);
  const a = obj(d.attributes);
  if (!a.address) return null;
  const rel = obj(d.relationships);
  const relId = (k: string) => String(obj(obj(rel[k]).data).id ?? "");
  const base = relId("base_token").replace(/^solana_/, "");
  const quote = relId("quote_token").replace(/^solana_/, "");
  const orientation = base === mint ? "base" : quote === mint ? "quote" : "other";
  const pc = obj(a.price_change_percentage);
  const vol = obj(a.volume_usd);
  const tx = obj(a.transactions);
  const change: PoolView["change"] = {};
  const volume: PoolView["volume"] = {};
  const traders: PoolView["traders"] = {};
  for (const { key } of WINDOWS) {
    const c = num(pc[key]);
    if (c !== null && orientation !== "other") change[key] = orientation === "base" ? c : c > -100 ? (1 / (1 + c / 100) - 1) * 100 : NaN;
    if (change[key] !== undefined && !Number.isFinite(change[key])) delete change[key];
    const v = num(vol[key]);
    if (v !== null) volume[key] = v;
    const u = num(obj(tx[key]).unique_traders);
    if (u !== null) traders[key] = u;
  }
  const priceUsd = orientation === "base" ? num(a.base_token_price_usd) : orientation === "quote" ? num(a.quote_token_price_usd) : null;
  return {
    address: String(a.address),
    name: String(a.name ?? ""),
    dex: relId("dex") || null,
    createdAt: typeof a.pool_created_at === "string" ? a.pool_created_at : null,
    orientation,
    priceUsd,
    change,
    volume,
    traders,
    reserveUsd: num(a.reserve_in_usd),
  };
}

export type InfoView = { symbol: string; name: string; coinId: string | null; categoryIds: string[]; categoryNames: string[]; holderCount: Num; top10Pct: Num };

export function parseInfo(body: unknown): InfoView | null {
  const a = obj(obj(obj(body).data).attributes);
  if (!a.address) return null;
  const holders = obj(a.holders);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    symbol: String(a.symbol ?? ""),
    name: String(a.name ?? ""),
    coinId: typeof a.coingecko_coin_id === "string" && a.coingecko_coin_id ? a.coingecko_coin_id : null,
    categoryIds: strings(a.gt_category_ids),
    categoryNames: strings(a.categories),
    holderCount: num(holders.count),
    top10Pct: num(obj(holders.distribution_percentage).top_10),
  };
}

export type Trade = { at: number; kind: "buy" | "sell"; usd: number; wallet: string };

export function parseTrades(body: unknown): Trade[] {
  const list = obj(body).data;
  if (!Array.isArray(list)) return [];
  const out: Trade[] = [];
  for (const t of list) {
    const a = obj(obj(t).attributes);
    const at = Date.parse(String(a.block_timestamp ?? ""));
    const usd = num(a.volume_in_usd);
    if (!Number.isFinite(at) || usd === null || (a.kind !== "buy" && a.kind !== "sell") || a.is_anomalous === true) continue;
    out.push({ at, kind: a.kind, usd, wallet: String(a.tx_from_address ?? "") });
  }
  return out;
}

export function parseHolderChart(body: unknown): { at: number; count: number }[] {
  const list = obj(obj(obj(body).data).attributes).token_holders_list;
  if (!Array.isArray(list)) return [];
  return list
    .map((p) => (Array.isArray(p) ? { at: Date.parse(String(p[0])), count: num(p[1]) } : null))
    .filter((p): p is { at: number; count: number } => !!p && Number.isFinite(p.at) && p.count !== null)
    .sort((x, y) => x.at - y.at);
}

export type Insight = { title: string; postedAt: string | null };
export function parseInsights(body: unknown): Insight[] {
  const list = Array.isArray(body) ? body : obj(body).data;
  if (!Array.isArray(list)) return [];
  return list.map((x) => obj(x)).map((x) => ({ title: String(x.title ?? ""), postedAt: typeof x.posted_at === "string" ? x.posted_at : null }));
}

export type SectorPool = { token: string; change: Partial<Record<Win, number>>; volume24h: Num };
export function parseCategoryPools(body: unknown): SectorPool[] {
  const list = obj(body).data;
  if (!Array.isArray(list)) return [];
  const out: SectorPool[] = [];
  for (const p of list) {
    const d = obj(p);
    const id = String(d.id ?? "");
    if (!id.startsWith("solana_")) continue; // categories span networks; the sector we compare with is Solana's
    const a = obj(d.attributes);
    const token = String(obj(obj(obj(d.relationships).base_token).data).id ?? "").replace(/^solana_/, "");
    const pc = obj(a.price_change_percentage);
    const change: SectorPool["change"] = {};
    for (const { key } of WINDOWS) {
      const c = num(pc[key]);
      if (c !== null) change[key] = c;
    }
    out.push({ token, change, volume24h: num(a.h24_volume_usd) });
  }
  return out;
}

export type LiquidityEvent = { at: number; kind: "add" | "remove"; usd: number };
export function parseLiquidityEvents(body: unknown): { events: LiquidityEvent[]; more: boolean } {
  const b = obj(body);
  const list = Array.isArray(b.data) ? b.data : [];
  const events: LiquidityEvent[] = [];
  for (const e of list) {
    const a = obj(obj(e).attributes);
    const at = Date.parse(String(a.block_timestamp ?? ""));
    const usd = num(a.volume_in_usd);
    if (!Number.isFinite(at) || usd === null || (a.kind !== "add" && a.kind !== "remove")) continue;
    events.push({ at, kind: a.kind, usd });
  }
  return { events, more: !!obj(b.meta).next_cursor };
}

// ----------------------------------------------------------------------------------------------- formatting

/** "+18%", "-3.1%", "-0.04%", "0%": signed, one decimal under 10, two under 1. */
export function formatPct(v: number, signed = true): string {
  const a = Math.abs(v);
  const r = a < 1 ? Math.round(v * 100) / 100 : a < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  if (r === 0) return "0%";
  return `${signed && r > 0 ? "+" : ""}${r}%`;
}
const plainPct = (v: number) => formatPct(v, false);

export function windowWords(minutes: number): string {
  if (minutes % 1440 === 0 && minutes >= 1440) return minutes === 1440 ? "24 hours" : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function timeWords(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

const usdSigned = (v: number) => (v < 0 ? `-${formatUsd(-v)}` : `+${formatUsd(v)}`);
const categoryWords = (id: string, names: string[], ids: string[]) => cleanName(names[ids.indexOf(id)] || id.replace(/-/g, " "));

/** The pool window that covers at least `minutes` (the 24-hour window for anything longer). */
export function windowFor(minutes: number): { key: Win; minutes: number } {
  return WINDOWS.find((w) => w.minutes >= minutes) ?? WINDOWS[WINDOWS.length - 1];
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The case file's id time: the trigger time (or the snapshot's) rounded down to 15 minutes. */
export function roundTo15(iso: string): string {
  const t = Date.parse(iso);
  const ms = Number.isFinite(t) ? t : 0;
  return new Date(ms - (ms % (15 * 60_000))).toISOString().replace(":00.000Z", "Z");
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
  tradeCallIds: string[];
  sector: { name: string; changePct: number; tokens: number; callIds: string[] } | null;
  liquidityRemovedPct: number | null; // net, of the pool 24 hours ago (estimated)
  liquidityCallIds: string[];
  news48h: number; // CoinGecko news and insights in the last 48 hours
  newsCallIds: string[];
  newsTop?: { title: string; source: string } | null; // the latest headline, when there is one
  holdersChange24hPct: number | null; // only for tokens old enough to have holder data
  holderCallIds: string[];
};

export type Verdict = { code: string; text: string; callIds: string[]; cause: boolean };

/**
 * Our rules, in order of strength. Causes: liquidity pulled; the token barely trading (then its few small trades are the
 * answer, and no single wallet or side of the trades is named as a cause on its own); one wallet behind the move (net of
 * its trades the other way, and big enough against the pool); a sector move (same way, between half and twice as far);
 * big trades on one side (big enough against the pool); losing holders. Context: news in the last 48 hours, the token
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
    v.push({ code: "liquidity_pulled", text: `liquidity was pulled: about ${plainPct(e.liquidityRemovedPct)} of its main pool removed in 24 hours`, callIds: e.liquidityCallIds, cause: true });
  }
  if (thin && pool !== null && dayVol !== null) {
    const biggest = down ? e.biggestSellUsd : e.biggestBuyUsd;
    const big = typeof biggest === "number" && biggest > 0 ? ` (the biggest ${formatUsd(biggest)})` : "";
    v.push({
      code: "thin_trading",
      text: `it barely traded: only ${formatUsd(dayVol)} changed hands on its main pool in 24 hours, against ${formatUsd(pool)} in the pool, so a few small trades${big} were enough to move its price`,
      callIds: ids(e.poolCallIds, e.tradeCallIds, e.moveCallIds),
      cause: true,
    });
  }
  const usdWords = (usd: number | undefined) => (usd !== undefined && usd > 0 ? `${formatUsd(usd)} net, ` : "");
  if (!thin && down && e.topSeller && e.topSeller.sharePct >= ONE_WALLET_SHARE_PCT && sizeable(e.topSeller.usd)) {
    v.push({ code: "one_wallet_sold", text: `one wallet (${shortAddress(e.topSeller.wallet)}) sold ${usdWords(e.topSeller.usd)}${plainPct(e.topSeller.sharePct)} of the pool's trading in ${win}`, callIds: e.topSeller.callIds, cause: true });
  }
  if (!thin && up && e.topBuyer && e.topBuyer.sharePct >= ONE_WALLET_SHARE_PCT && sizeable(e.topBuyer.usd)) {
    v.push({ code: "one_wallet_bought", text: `one wallet (${shortAddress(e.topBuyer.wallet)}) bought ${usdWords(e.topBuyer.usd)}${plainPct(e.topBuyer.sharePct)} of the pool's trading in ${win}`, callIds: e.topBuyer.callIds, cause: true });
  }
  if (m !== null && e.sector && Math.abs(m) >= SECTOR_MIN_PCT) {
    const s = e.sector.changePct;
    const sameWay = Math.sign(s) === Math.sign(m);
    const [as, am] = [Math.abs(s), Math.abs(m)];
    const sectorCalls = ids(e.sector.callIds, e.moveCallIds);
    if (sameWay && as >= SECTOR_MIN_PCT && as >= am / 2 && as <= am * 2) {
      v.push({ code: "sector_move", text: `it moved with its sector: the ${e.sector.name} sector ${s > 0 ? "rose" : "fell"} ${plainPct(as)} in ${win}`, callIds: sectorCalls, cause: true });
    } else if (sameWay && as > am * 2) {
      v.push({ code: "sector_moved_more", text: `its sector moved further: the ${e.sector.name} sector ${s > 0 ? "rose" : "fell"} ${plainPct(as)} in ${win}`, callIds: sectorCalls, cause: false });
    } else if (!sameWay || as < am / 4) {
      v.push({ code: "moved_alone", text: `it moved alone: the ${e.sector.name} sector moved ${formatPct(s)} in ${win}`, callIds: sectorCalls, cause: false });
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
    v.push({ code: "holders_falling", text: `holders are leaving: ${formatPct(e.holdersChange24hPct)} holders in 24 hours`, callIds: e.holderCallIds, cause: true });
  }
  if (e.news48h > 0) {
    v.push({ code: "news_recent", text: `CoinGecko has ${e.news48h} news item${e.news48h === 1 ? "" : "s"} about it from the last ${NEWS_HOURS} hours`, callIds: e.newsCallIds, cause: false });
  }
  if (!v.some((x) => x.cause)) {
    const all = ids(e.moveCallIds, e.tradeCallIds, e.sector?.callIds, e.liquidityCallIds, e.newsCallIds, e.holderCallIds);
    if (e.newsTop) {
      // Nothing on chain explains it, but there is fresh news: lead with the headline (news, not proof).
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

// ----------------------------------------------------------------------------------------------- the investigation

class Budget {
  used = 0;
  constructor(readonly max: number) {}
  take(): boolean {
    if (this.used >= this.max) return false;
    this.used++;
    return true;
  }
}

export async function investigate(input: InvestigateInput, deps: InvestigateDeps): Promise<Candidate> {
  const { mint, snapshot, trigger } = input;
  const { cg } = deps;
  const now = (deps.now?.() ?? new Date()).getTime();
  const budget = new Budget(Math.min(deps.maxCalls ?? MAX_CALLS, MAX_CALLS));
  const f = new FactList(new Date(now).toISOString());
  const sections = new Map<SectionId, Section>();
  const validMint = BASE58.test(mint);

  /** Adds a fact only when it has calls behind it and a display string; returns it for a section. */
  const fact = (x: Omit<Fact, "id" | "asOf"> & { asOf?: string }): Fact[] => {
    if (!x.callIds.length || !x.display) return [];
    return [f.add(x)];
  };

  const read = async <T>(label: string, path: string, shown: string, params: Record<string, string | number>, cacheTtl: number): Promise<Read<T>> => {
    if (!budget.take()) return { ok: false, why: "skipped" };
    try {
      const r = await cg.request<T>(label, path, shown, params, { cacheTtl, timeoutMs: 15_000, retries: 1 });
      return { ok: true, data: r.data, call: r.call };
    } catch (e) {
      const call = e instanceof CallError ? e.record : undefined;
      return { ok: false, why: call?.status === 404 ? "not_found" : "error", call };
    }
  };
  const everyCall = (...rs: (Read<unknown> | null)[]) => ids(rs.map((r) => r?.call?.id));

  // ---- phase 1: token info, the main pool, holder history (independent of each other)
  const market = Object.hasOwn(snapshot.markets, mint) ? snapshot.markets[mint] : undefined;
  const marketCall = snapshot.callIds.markets[mint];
  const knownPool = market?.topPool && BASE58.test(market.topPool) ? market.topPool : null;
  const [infoR, poolR, holdersR] = validMint
    ? await Promise.all([
        read<unknown>("token details and categories", `/onchain/networks/solana/tokens/${mint}/info`, "/onchain/networks/solana/tokens/{address}/info", {}, 3600),
        knownPool
          ? read<unknown>("its main pool: price moves, volume, liquidity", `/onchain/networks/solana/pools/${knownPool}`, "/onchain/networks/solana/pools/{pool}", {}, 60)
          : read<unknown>("its main pool: price moves, volume, liquidity", `/onchain/networks/solana/tokens/${mint}/pools`, "/onchain/networks/solana/tokens/{address}/pools", { page: 1 }, 60),
        read<unknown>("holder count over 7 days", `/onchain/networks/solana/tokens/${mint}/holders_chart`, "/onchain/networks/solana/tokens/{address}/holders_chart", { days: "7" }, 900),
      ])
    : ([{ ok: false, why: "error" }, { ok: false, why: "error" }, { ok: false, why: "error" }] as Read<unknown>[]);
  const info = infoR.ok ? parseInfo(infoR.data) : null;
  const pool = poolR.ok ? parsePool(poolR.data, mint) : null;
  const poolCall = poolR.ok && pool ? poolR.call.id : null;
  const infoCall = infoR.ok && info ? infoR.call.id : null;

  const symbol = cleanSymbol(market?.symbol || info?.symbol);
  const name = cleanName(market?.name || info?.name) || undefined;
  const label = symbol ? `${symbol} (${shortAddress(mint)})` : `token ${shortAddress(mint)}`;
  const ownCoinId = [market?.coinId, info?.coinId].find((x): x is string => typeof x === "string" && SLUG.test(x)) ?? null;
  // News is filed under the coin itself, not under a wrapped or bridged copy of it on Solana ("wrapped-solana",
  // "omnibridge-bridged-zcash-solana"): find the coin it tracks, by an exact symbol match on CoinGecko's search.
  const tracked = ownCoinId && WRAPPED.test(ownCoinId) ? await trackedCoin(ownCoinId, cleanSymbol(market?.symbol || info?.symbol || "") ?? "") : null;
  const coinId = tracked?.coinId ?? ownCoinId;
  // "ZEC here is Zcash on Solana" (why.ts) only when the match is surely that coin: its id or name is in the copy's own
  // CoinGecko id or name ("omnibridge-bridged-zcash-solana", "Zcash (Omnibridge)"). A symbol shared by another coin
  // is not. News still uses the match, as before.
  const tracks = tracked && (tracked.coinId === "solana" || sameCoin(tracked, [ownCoinId ?? "", market?.name ?? "", info?.name ?? ""])) ? { coinId: tracked.coinId, name: tracked.name } : null;
  const poolAge = pool?.createdAt ? (now - Date.parse(pool.createdAt)) / 3_600_000 : null;

  // The window the verdict judges: the trigger's, or (scheduled) whichever of 1 h and 24 h moved more.
  let windowMinutes: number;
  let movePct: number | null;
  if (trigger.kind === "move") {
    windowMinutes = Math.max(1, Math.round(trigger.windowMinutes));
    movePct = Number.isFinite(trigger.changePct) ? trigger.changePct : null;
  } else {
    const h1 = pool?.change.h1;
    const h24 = pool?.change.h24;
    if (h1 !== undefined && (h24 === undefined || Math.abs(h1) >= Math.abs(h24))) [windowMinutes, movePct] = [60, h1];
    else if (h24 !== undefined) [windowMinutes, movePct] = [1440, h24];
    else [windowMinutes, movePct] = [1440, null];
  }
  const win = windowFor(windowMinutes);
  const winWords = windowWords(windowMinutes);
  const windowEnd = trigger.kind === "move" && Number.isFinite(Date.parse(trigger.at)) ? Math.min(Date.parse(trigger.at), now) : now;
  const windowVolume = pool?.volume[win.key] ?? null;
  const moveCallIds = trigger.kind === "move" ? ids(marketCall, poolCall) : ids(poolCall);

  // ---- phase 2: everything that needs the pool or the token's details
  const sectorId = info?.categoryIds.find((c) => SLUG.test(c) && !NOT_A_SECTOR.test(c)) ?? null;
  const tradeFloor = windowVolume && windowVolume > 0 ? Math.floor(windowVolume / 1000) : 0; // trades under 0.1% of the window's volume are noise
  const from = new Date(now - NEWS_HOURS * 3_600_000).toISOString().slice(0, 10);
  const [tradesR, newsR, insightsR, sectorR, liqR] = await Promise.all([
    pool
      ? read<unknown>(
          "recent big trades on its main pool",
          `/onchain/networks/solana/pools/${pool.address}/trades`,
          "/onchain/networks/solana/pools/{pool}/trades",
          { token: mint, per_page: 300, ...(tradeFloor >= 1 ? { trade_volume_in_usd_greater_than: tradeFloor } : {}), ...(windowMinutes > 1440 ? { trading_period: "7d" } : {}) },
          60,
        )
      : null,
    coinId ? newsRead(coinId) : null,
    coinId ? read<unknown>(`CoinGecko insights about ${coinId}`, "/insights", "/insights", { coin_id: coinId, per_page: 10, from }, 900) : null,
    sectorId ? read<unknown>(`how its sector (${sectorId}) did`, `/onchain/categories/${sectorId}/pools`, "/onchain/categories/{category_id}/pools", { sort: "h24_volume_usd_desc", page: 1 }, 300) : null,
    pool && pool.dex && LIQUIDITY_EVENT_DEXES.has(pool.dex)
      ? read<unknown>("liquidity added and removed on its main pool", `/onchain/networks/solana/pools/${pool.address}/liquidity_events`, "/onchain/networks/solana/pools/{pool}/liquidity_events", { per_page: 50 }, 120)
      : null,
  ]);

  async function trackedCoin(own: string, sym: string): Promise<{ coinId: string; name: string } | null> {
    if (own === "wrapped-solana") return { coinId: "solana", name: "Solana" };
    if (!sym) return null;
    try {
      const r = await cg.request<{ coins?: { id?: string; name?: string; symbol?: string; market_cap_rank?: number | null }[] }>(
        `the coin ${sym} tracks`,
        "/search",
        "/search",
        { query: sym },
        { cacheTtl: 86_400, timeoutMs: 10_000, retries: 1 },
      );
      const best = (r.data.coins ?? [])
        .filter((c) => typeof c.id === "string" && SLUG.test(c.id) && !WRAPPED.test(c.id) && (c.symbol ?? "").toUpperCase() === sym.toUpperCase() && typeof c.market_cap_rank === "number")
        .sort((a, b) => (a.market_cap_rank as number) - (b.market_cap_rank as number))[0];
      return best?.id ? { coinId: best.id, name: cleanName(best.name) || sym } : null;
    } catch {
      return null;
    }
  }

  async function newsRead(id: string): Promise<Read<NewsItem[]>> {
    if (!budget.take()) return { ok: false, why: "skipped" };
    const r = await cg.news([id], 10); // never throws; a failed call comes back as its record
    const call = r.calls[0];
    if (!call) return { ok: false, why: "error" };
    if (call.status !== 200) return { ok: false, why: call.status === 404 ? "not_found" : "error", call };
    return { ok: true, data: r.articles, call };
  }

  const ev: Evidence = {
    movePct,
    windowMinutes,
    moveCallIds,
    topSeller: null,
    topBuyer: null,
    bigSellsUsd: null,
    bigBuysUsd: null,
    windowVolumeUsd: windowVolume,
    tradeCallIds: [],
    sector: null,
    liquidityRemovedPct: null,
    liquidityCallIds: [],
    news48h: 0,
    newsCallIds: [],
    holdersChange24hPct: null,
    holderCallIds: [],
    poolUsd: pool?.reserveUsd ?? null,
    dayVolumeUsd: pool?.volume.h24 ?? null,
    poolCallIds: ids(poolCall),
  };
  const put = (id: SectionId, title: string, status: Section["status"], finding: string, facts: Fact[]) => sections.set(id, { id, title, status, finding, facts });
  const failWords = (r: Read<unknown> | null, what: string) =>
    !r ? `${what}: not asked.` : !r.ok && r.why === "skipped" ? `${what}: skipped to stay within ${MAX_CALLS} CoinGecko calls.` : `CoinGecko did not answer about ${what}.`;

  // ---- price
  {
    const facts: Fact[] = [];
    const parts: string[] = [];
    if (trigger.kind === "move" && movePct !== null) {
      facts.push(...fact({ label: `change in ${label}'s price over ${winWords}`, value: movePct, unit: "pct", display: formatPct(movePct), callIds: moveCallIds }));
      if (trigger.fromUsd !== null && trigger.toUsd !== null && Number.isFinite(trigger.fromUsd) && Number.isFinite(trigger.toUsd)) {
        facts.push(...fact({ label: `${label}'s price before the move`, value: trigger.fromUsd, unit: "usd", display: formatPrice(trigger.fromUsd), callIds: moveCallIds }));
        facts.push(...fact({ label: `${label}'s price after the move`, value: trigger.toUsd, unit: "usd", display: formatPrice(trigger.toUsd), callIds: moveCallIds }));
        parts.push(`${label} moved ${formatPct(movePct)} in ${winWords}, from ${formatPrice(trigger.fromUsd)} to ${formatPrice(trigger.toUsd)}.`);
      } else parts.push(`${label} moved ${formatPct(movePct)} in ${winWords}.`);
    }
    if (pool && poolCall) {
      if (pool.priceUsd !== null) facts.push(...fact({ label: `${label}'s price now on its main pool`, value: pool.priceUsd, unit: "usd", display: formatPrice(pool.priceUsd), callIds: [poolCall] }));
      for (const [key, words] of [["h1", "1 hour"], ["h24", "24 hours"]] as const) {
        const c = pool.change[key];
        if (c !== undefined) facts.push(...fact({ label: `change in its main pool's price over ${words}`, value: c, unit: "pct", display: formatPct(c), callIds: [poolCall] }));
      }
      const h1 = pool.change.h1;
      const h24 = pool.change.h24;
      if (h1 !== undefined || h24 !== undefined) parts.push(`On its main pool: ${[h1 !== undefined ? `${formatPct(h1)} in 1 hour` : null, h24 !== undefined ? `${formatPct(h24)} in 24 hours` : null].filter(Boolean).join(", ")}.`);
    }
    if (facts.length) put("price", "The move", "ok", parts.join(" "), facts);
    else if (trigger.kind === "move" && movePct !== null) put("price", "The move", "no_data", `${label} moved ${formatPct(movePct)} in ${winWords} by our watch, but CoinGecko gave no price data to back it.`, []);
    else if (poolR.ok || poolR.why === "not_found") put("price", "The move", "no_data", `CoinGecko has no price history for ${label}'s pools.`, []);
    else put("price", "The move", "error", failWords(poolR, `${label}'s price`), []);
  }

  // ---- trades
  {
    const title = "Recent trades";
    if (!pool) put("trades", title, poolR.ok ? "no_data" : "error", poolR.ok ? `CoinGecko lists no pool for ${label}, so there are no trades to read.` : failWords(poolR, `${label}'s main pool`), []);
    else if (!tradesR || !tradesR.ok) put("trades", title, tradesR && !tradesR.ok && tradesR.why === "not_found" ? "no_data" : "error", failWords(tradesR, "recent trades"), []);
    else {
      const all = parseTrades(tradesR.data);
      const start = windowEnd - windowMinutes * 60_000;
      const inWin = all.filter((t) => t.at >= start && t.at <= windowEnd);
      const c = [tradesR.call.id];
      const floorWords = tradeFloor >= 1 ? ` over ${formatUsd(tradeFloor)}` : "";
      if (!inWin.length) {
        put("trades", title, "no_data", `No trades${floorWords} on its main pool in the ${winWords} before ${timeWords(windowEnd)}.`, fact({ label: `trades${floorWords} on its main pool in the window`, value: 0, unit: "count", display: "0", callIds: c }));
      } else {
        const sells = inWin.filter((t) => t.kind === "sell");
        const buys = inWin.filter((t) => t.kind === "buy");
        const sum = (xs: Trade[]) => xs.reduce((s, t) => s + t.usd, 0);
        const sellUsd = sum(sells);
        const buyUsd = sum(buys);
        const byWallet = new Map<string, { sold: number; bought: number }>();
        for (const t of inWin) {
          const w = byWallet.get(t.wallet) ?? { sold: 0, bought: 0 };
          if (t.kind === "sell") w.sold += t.usd;
          else w.bought += t.usd;
          byWallet.set(t.wallet, w);
        }
        // Net per wallet, so a bot trading both ways is not read as one big seller or buyer.
        const nets = [...byWallet].filter(([w]) => !!w).map(([w, x]) => ({ wallet: w, net: x.bought - x.sold }));
        const topSeller = [...nets].sort((a, b) => a.net - b.net)[0];
        const topBuyer = [...nets].sort((a, b) => b.net - a.net)[0];
        const biggestSell = sells.sort((a, b) => b.usd - a.usd)[0];
        const biggestBuy = buys.sort((a, b) => b.usd - a.usd)[0];
        const facts: Fact[] = [];
        facts.push(...fact({ label: `trades${floorWords} on its main pool in the ${winWords} before ${timeWords(windowEnd)}`, value: inWin.length, unit: "count", display: String(inWin.length), callIds: c }));
        if (biggestSell) facts.push(...fact({ label: `biggest single sell (wallet ${shortAddress(biggestSell.wallet)}, ${timeWords(biggestSell.at)})`, value: biggestSell.usd, unit: "usd", display: formatUsd(biggestSell.usd), callIds: c }));
        if (biggestBuy) facts.push(...fact({ label: `biggest single buy (wallet ${shortAddress(biggestBuy.wallet)}, ${timeWords(biggestBuy.at)})`, value: biggestBuy.usd, unit: "usd", display: formatUsd(biggestBuy.usd), callIds: c }));
        facts.push(...fact({ label: `sold in these trades`, value: sellUsd, unit: "usd", display: formatUsd(sellUsd), callIds: c }));
        facts.push(...fact({ label: `bought in these trades`, value: buyUsd, unit: "usd", display: formatUsd(buyUsd), callIds: c }));
        facts.push(...fact({ label: `net buying (+) or selling (-) in these trades`, value: buyUsd - sellUsd, unit: "usd", display: usdSigned(buyUsd - sellUsd), callIds: c, ours: true }));
        facts.push(...fact({ label: `distinct wallets behind these trades`, value: byWallet.size, unit: "count", display: String(byWallet.size), callIds: c }));
        const traders = pool.traders[win.key];
        if (traders !== undefined && poolCall) facts.push(...fact({ label: `distinct traders on its main pool, all sizes, last ${windowWords(win.minutes)}`, value: traders, unit: "count", display: String(traders), callIds: [poolCall] }));
        const share = (usd: number) => (windowVolume && windowVolume > 0 ? Math.min(100, (usd / windowVolume) * 100) : null);
        const tradeIds = ids(c, poolCall);
        if (topSeller && topSeller.net < 0) {
          const s = share(-topSeller.net);
          if (s !== null) {
            ev.topSeller = { wallet: topSeller.wallet, sharePct: s, callIds: tradeIds, usd: -topSeller.net };
            facts.push(...fact({ label: `share of the pool's ${windowWords(win.minutes)} volume sold, net, by its biggest seller (${shortAddress(topSeller.wallet)})`, value: s, unit: "pct", display: plainPct(s), callIds: tradeIds, ours: true }));
          }
        }
        if (topBuyer && topBuyer.net > 0) {
          const s = share(topBuyer.net);
          if (s !== null) {
            ev.topBuyer = { wallet: topBuyer.wallet, sharePct: s, callIds: tradeIds, usd: topBuyer.net };
            facts.push(...fact({ label: `share of the pool's ${windowWords(win.minutes)} volume bought, net, by its biggest buyer (${shortAddress(topBuyer.wallet)})`, value: s, unit: "pct", display: plainPct(s), callIds: tradeIds, ours: true }));
          }
        }
        ev.bigSellsUsd = sellUsd;
        ev.bigBuysUsd = buyUsd;
        ev.tradesInWindow = inWin.length;
        ev.biggestSellUsd = biggestSell?.usd ?? null;
        ev.biggestBuyUsd = biggestBuy?.usd ?? null;
        ev.tradeCallIds = tradeIds;
        const net = buyUsd - sellUsd;
        const finding = [
          `${inWin.length} trade${inWin.length === 1 ? "" : "s"}${floorWords} on its main pool in the ${winWords} before ${timeWords(windowEnd)}, from ${byWallet.size} wallet${byWallet.size === 1 ? "" : "s"}: ${formatUsd(sellUsd)} sold, ${formatUsd(buyUsd)} bought (net ${net >= 0 ? "buying" : "selling"} ${formatUsd(Math.abs(net))}).`,
          biggestSell ? `Biggest sell ${formatUsd(biggestSell.usd)} by ${shortAddress(biggestSell.wallet)}.` : "",
          biggestBuy ? `Biggest buy ${formatUsd(biggestBuy.usd)} by ${shortAddress(biggestBuy.wallet)}.` : "",
          all.length >= 300 && all[all.length - 1].at > start ? "CoinGecko's 300-trade page did not reach the start of the window, so these are the latest trades only." : "",
        ]
          .filter(Boolean)
          .join(" ");
        put("trades", title, "ok", finding, facts);
      }
    }
  }

  // ---- holders
  {
    const title = "Holders";
    const facts: Fact[] = [];
    const parts: string[] = [];
    const young = poolAge !== null && poolAge < YOUNG_TOKEN_HOURS;
    const chart = holdersR.ok ? parseHolderChart(holdersR.data) : [];
    if (holdersR.ok && chart.length >= 1) {
      const c = [holdersR.call.id];
      const last = chart[chart.length - 1];
      const dayAgo = [...chart].reverse().find((p) => p.at <= last.at - 24 * 3_600_000);
      const first = chart[0];
      facts.push(...fact({ label: `holders of ${label} (${timeWords(last.at)})`, value: last.count, unit: "count", display: last.count.toLocaleString("en-US"), callIds: c, asOf: new Date(last.at).toISOString() }));
      parts.push(`${last.count.toLocaleString("en-US")} holders`);
      if (dayAgo && dayAgo.count > 0) {
        const ch = (last.count / dayAgo.count - 1) * 100;
        facts.push(...fact({ label: "change in holder count over 24 hours", value: ch, unit: "pct", display: formatPct(ch), callIds: c }));
        parts.push(`${formatPct(ch)} in 24 hours`);
        if (!young) {
          ev.holdersChange24hPct = ch;
          ev.holderCallIds = c;
        }
      }
      if (first !== last && first.count > 0 && last.at - first.at >= 2 * 86_400_000) {
        const ch = (last.count / first.count - 1) * 100;
        const days = Math.round((last.at - first.at) / 86_400_000);
        facts.push(...fact({ label: `change in holder count over ${days} days`, value: ch, unit: "pct", display: formatPct(ch), callIds: c }));
        parts.push(`${formatPct(ch)} in ${days} days`);
      }
    }
    if (info && infoCall && info.top10Pct !== null) {
      facts.push(...fact({ label: "share of the supply held by the top 10 holders", value: info.top10Pct, unit: "pct", display: plainPct(info.top10Pct), callIds: [infoCall] }));
      parts.push(`top 10 hold ${plainPct(info.top10Pct)}`);
    }
    const youngNote = young ? ` ${label}'s main pool is under ${YOUNG_TOKEN_HOURS} hours old, when holder data is often thin; we treat it as unknown, not as a signal.` : "";
    if (facts.length) put("holders", title, "ok", `${parts.join("; ")}.${youngNote}`.replace(/^./, (s) => s.toUpperCase()), facts);
    else if (!holdersR.ok && holdersR.why !== "not_found" && !infoR.ok) put("holders", title, "error", failWords(holdersR, "holders"), []);
    else put("holders", title, "no_data", `CoinGecko has no holder data for ${label} yet, so holders are unknown.${youngNote}`, []);
  }

  // ---- news
  {
    const title = "News";
    if (!coinId) put("news", title, "no_data", `${label} has no CoinGecko coin page, so there is no CoinGecko news or insight about it.`, []);
    else if ((!newsR || !newsR.ok) && (!insightsR || !insightsR.ok)) put("news", title, "error", failWords(newsR ?? insightsR, "news"), []);
    else {
      const since = now - NEWS_HOURS * 3_600_000;
      const recent = <T extends { postedAt: string | null }>(xs: T[]) =>
        xs.filter((x) => x.postedAt && Date.parse(x.postedAt) >= since && Date.parse(x.postedAt) <= now + 300_000).sort((a, b) => Date.parse(b.postedAt!) - Date.parse(a.postedAt!));
      const articles = newsR && newsR.ok ? recent(newsR.data) : [];
      const insights = insightsR && insightsR.ok ? recent(parseInsights(insightsR.data)) : [];
      const callIdsNews = ids(newsR?.ok ? newsR.call.id : null, insightsR?.ok ? insightsR.call.id : null);
      const facts: Fact[] = [];
      const n = articles.length + insights.length;
      facts.push(...fact({ label: `CoinGecko news and insights about ${label} in the last ${NEWS_HOURS} hours`, value: n, unit: "count", display: String(n), callIds: callIdsNews }));
      for (const a of articles.slice(0, 3)) {
        const url = safeUrl(a.url);
        const t = cleanQuote(a.title, 120);
        if (!t || !url || !newsR?.ok) continue;
        // The page draws a news fact as a link: label = the headline, value = the article URL, display = the source.
        facts.push(...fact({ label: t, value: url, unit: "text", display: cleanText(a.source, 40) || "CoinGecko", callIds: [newsR.call.id], asOf: a.postedAt! }));
      }
      for (const i of insights.slice(0, 2)) {
        const t = cleanQuote(i.title, 120);
        if (!t || !insightsR?.ok) continue;
        facts.push(...fact({ label: t, value: `https://www.coingecko.com/en/coins/${coinId}`, unit: "text", display: "CoinGecko insight", callIds: [insightsR.call.id], asOf: i.postedAt! }));
      }
      ev.news48h = n;
      ev.newsCallIds = callIdsNews;
      // The headline most likely about this move: it names the coin, and says the price went the same way; then the
      // newest. Only headlines we would also link to (a safe URL). Our own scoring.
      const coinWords = [cleanSymbol(market?.symbol || info?.symbol || ""), cleanName(market?.name || info?.name || ""), coinId?.split("-")[0] ?? ""]
        .map((w) => (w ?? "").toLowerCase().replace(/^wrapped\s+/, "").trim())
        .filter((w) => w.length >= 3);
      const UP = /\b(jumps?|surges?|soars?|rall(y|ies)|rises?|gains?|climbs?|spikes?|pumps?|rockets?|breaks? out)\b/i;
      const DOWN = /\b(drops?|falls?|plunges?|sinks?|slides?|tumbles?|crash(es)?|dumps?|declines?|slumps?)\b/i;
      const score = (t: string) => {
        const low = t.toLowerCase();
        let n = coinWords.some((w) => low.includes(w)) ? 2 : 0;
        if (movePct !== null && (movePct >= 0 ? UP : DOWN).test(t)) n += 2;
        if (/\d+(\.\d+)?%/.test(t)) n += 1;
        return n;
      };
      const linkable = articles
        .filter((x) => safeUrl(x.url) && cleanQuote(x.title, 120))
        .map((x, i) => ({ x, s: score(x.title) * 100 - i }))
        .sort((a, b) => b.s - a.s)[0]?.x;
      ev.newsTop = linkable
        ? { title: cleanQuote(linkable.title, 120), source: cleanText(linkable.source, 40) || "CoinGecko" }
        : insights[0] && cleanQuote(insights[0].title, 120)
          ? { title: cleanQuote(insights[0].title, 120), source: "CoinGecko insight" }
          : null;
      const missing = [newsR && !newsR.ok ? "news" : null, insightsR && !insightsR.ok ? "insights" : null].filter(Boolean);
      const finding =
        (n === 0
          ? `No CoinGecko news or insights about ${label} in the last ${NEWS_HOURS} hours.`
          : `${n} CoinGecko item${n === 1 ? "" : "s"} about ${label} in the last ${NEWS_HOURS} hours, latest: "${cleanQuote((articles[0] ?? insights[0]).title, 120)}".`) +
        (missing.length ? ` CoinGecko did not answer for ${missing.join(" and ")}.` : "");
      put("news", title, "ok", finding, facts);
    }
  }

  // ---- sector
  {
    const title = "Its sector";
    if (!info) put("sector", title, infoR.ok || (!infoR.ok && infoR.why === "not_found") ? "no_data" : "error", infoR.ok || (!infoR.ok && infoR.why === "not_found") ? `CoinGecko has no details for ${label}, so its sector is unknown.` : failWords(infoR, `${label}'s categories`), []);
    else if (!sectorId) put("sector", title, "no_data", info.categoryIds.length ? `${label}'s only CoinGecko categories are launchpads, not a sector to compare with.` : `CoinGecko lists no category for ${label}.`, []);
    else if (!sectorR || !sectorR.ok) put("sector", title, sectorR && !sectorR.ok && sectorR.why === "not_found" ? "no_data" : "error", failWords(sectorR, "its sector"), []);
    else {
      const sectorName = categoryWords(sectorId, info.categoryNames, info.categoryIds);
      const seen = new Set<string>([mint]);
      const changes: number[] = [];
      for (const p of parseCategoryPools(sectorR.data)) {
        if (!p.token || seen.has(p.token)) continue; // one pool per token (the busiest), never the token itself
        seen.add(p.token);
        const c = p.change[win.key];
        if (c !== undefined) changes.push(c);
      }
      const c = [sectorR.call.id];
      const facts: Fact[] = [];
      facts.push(...fact({ label: `the CoinGecko category we compared ${label} with`, value: sectorName, unit: "text", display: sectorName, callIds: ids(infoCall) }));
      if (changes.length < SECTOR_MIN_TOKENS) {
        put("sector", title, "no_data", `Too few other ${sectorName} tokens trade on Solana (${changes.length}) to measure the sector.`, facts);
      } else {
        const s = median(changes);
        const words = windowWords(win.minutes);
        facts.push(...fact({ label: `median change of the ${sectorName} sector's busiest Solana tokens over ${words}`, value: s, unit: "pct", display: formatPct(s), callIds: c, ours: true }));
        facts.push(...fact({ label: `${sectorName} tokens measured`, value: changes.length, unit: "count", display: String(changes.length), callIds: c }));
        ev.sector = { name: sectorName, changePct: s, tokens: changes.length, callIds: ids(c, infoCall) };
        const tok = movePct !== null ? ` while ${label} moved ${formatPct(movePct)}` : "";
        put("sector", title, "ok", `The ${sectorName} sector's ${changes.length} busiest Solana tokens moved ${formatPct(s)} (median) in ${words}${tok}.`, facts);
      }
    }
  }

  // ---- liquidity
  {
    const title = "Liquidity";
    if (!pool || !poolCall) put("liquidity", title, poolR.ok || poolR.why === "not_found" ? "no_data" : "error", poolR.ok || poolR.why === "not_found" ? `CoinGecko lists no pool for ${label}.` : failWords(poolR, `${label}'s main pool`), []);
    else {
      const facts: Fact[] = [];
      const parts: string[] = [];
      if (pool.reserveUsd !== null) {
        facts.push(...fact({ label: "liquidity in its main pool now", value: pool.reserveUsd, unit: "usd", display: formatUsd(pool.reserveUsd), callIds: [poolCall] }));
        parts.push(`Its main pool holds ${formatUsd(pool.reserveUsd)}`);
      }
      const v24 = pool.volume.h24;
      if (v24 !== undefined) {
        facts.push(...fact({ label: "traded on its main pool in 24 hours", value: v24, unit: "usd", display: formatUsd(v24), callIds: [poolCall] }));
        parts.push(`${formatUsd(v24)} traded in 24 hours`);
      }
      let note = "";
      if (liqR && liqR.ok) {
        const { events, more } = parseLiquidityEvents(liqR.data);
        const day = events.filter((e) => e.at >= now - 86_400_000);
        const added = day.filter((e) => e.kind === "add").reduce((s, e) => s + e.usd, 0);
        const removed = day.filter((e) => e.kind === "remove").reduce((s, e) => s + e.usd, 0);
        const c = ids(liqR.call.id);
        facts.push(...fact({ label: "liquidity added to its main pool in 24 hours", value: added, unit: "usd", display: formatUsd(added), callIds: c }));
        facts.push(...fact({ label: "liquidity removed from its main pool in 24 hours", value: removed, unit: "usd", display: formatUsd(removed), callIds: c }));
        // The pool a day ago, estimated as now plus what left minus what came in (ignores price moves on the reserve).
        const before = pool.reserveUsd !== null ? pool.reserveUsd + removed - added : null;
        if (before !== null && before > 0 && removed > added) {
          const pct = Math.min(100, ((removed - added) / before) * 100);
          ev.liquidityRemovedPct = pct;
          ev.liquidityCallIds = ids(c, poolCall);
          facts.push(...fact({ label: "net share of the pool removed in 24 hours (our estimate)", value: pct, unit: "pct", display: plainPct(pct), callIds: ids(c, poolCall), ours: true }));
          parts.push(`net ${formatUsd(removed - added)} of liquidity removed in 24 hours, about ${plainPct(pct)} of the pool`);
        } else parts.push(`${formatUsd(added)} added and ${formatUsd(removed)} removed in 24 hours`);
        if (more && day.length === events.length) note = " CoinGecko had more liquidity events than one page; the totals cover the latest only.";
      } else if (liqR && !liqR.ok) note = " CoinGecko did not answer for its liquidity events, so the change over 24 hours is unknown.";
      else note = " CoinGecko tracks liquidity changes only for PumpSwap and Meteora DAMM v2 pools, so the change over 24 hours is unknown.";
      if (facts.length) put("liquidity", title, "ok", `${parts.join("; ")}.${note}`, facts);
      else put("liquidity", title, "no_data", `CoinGecko has no liquidity figure for ${label}'s main pool.`, []);
    }
  }

  // ---- verdict
  const { verdicts, severity } = judge(ev);
  const primary = verdicts[0];
  // "No clear cause" rests on every call we made, answered or not: it is what they did not show.
  const fallback = everyCall(infoR, poolR, holdersR, tradesR, newsR, insightsR, sectorR, liqR);
  fact({ label: "what we found (our rules)", value: primary.text, unit: "text", display: primary.text, callIds: primary.callIds.length ? primary.callIds : fallback, ours: true });
  for (const v of verdicts.slice(1)) fact({ label: v.cause ? "also behind the move (our rules)" : "context (our rules)", value: v.text, unit: "text", display: v.text, callIds: v.callIds, ours: true });

  const order: SectionId[] = ["price", "trades", "holders", "news", "sector", "liquidity"];
  const at = trigger.kind === "move" && Number.isFinite(Date.parse(trigger.at)) ? trigger.at : snapshot.asOf;
  const caseFile: CaseFile = {
    subject: { mint, ...(symbol ? { symbol } : {}), ...(name ? { name } : {}), coinId, ...(tracks ? { tracks } : {}) },
    trigger,
    sections: order.map((id) => sections.get(id)!),
  };
  const reasonCodes = verdicts.map((v) => v.code);
  if (trigger.kind === "move") reasonCodes.unshift(`moved_${movePct !== null && movePct < 0 ? "down" : "up"}_${Math.round(Math.abs(movePct ?? 0))}pct_${windowMinutes}m`);
  return {
    id: `insight:${mint}:${roundTo15(at)}`,
    kind: "insight",
    subject: { mint, ...(symbol ? { symbol } : {}), ...(name ? { name } : {}) },
    severity,
    facts: f.facts,
    action: { type: "none" },
    reasonCodes,
    caseFile,
  };
}

/** A token price: four significant digits below $1 ("$0.1332", "$0.00001234"), cents from $1. */
export function formatPrice(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd >= 1) return formatUsd(usd);
  const digits = Math.min(12, Math.max(2, 3 - Math.floor(Math.log10(usd))));
  return `$${usd.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "")}`;
}

/** Only plain https links from news reach the page. */
function safeUrl(u: string): string | null {
  try {
    const url = new URL(u);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}
