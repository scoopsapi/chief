// CoinGecko API reader (Pro API, Analyst plan). Each function returns plain, typed data plus the call that produced it,
// so a card can cite "cg-4" for every number. Parsing is separate from fetching, so tests run on recorded answers.
import { CallLog, fetchJson, type CallRecord, type JsonCache } from "./calls";

export const CG_BASE = "https://pro-api.coingecko.com/api/v3";
export const NATIVE_SOL = "11111111111111111111111111111111"; // how wallet balances name native SOL
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

type Num = number | null;
const num = (v: unknown): Num => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export type Holding = {
  mint: string; // native SOL is mapped to the wrapped SOL mint so it can be priced like a token
  native: boolean;
  symbol: string;
  name: string;
  decimals: number;
  amount: Num;
  priceUsd: Num;
  valueUsd: Num; // null means CoinGecko could not value it (look-alike or illiquid token)
  change24hPct: Num;
  reserveUsd: Num; // liquidity across the token's pools
  coinId: string | null;
};

export type PnlEntry = {
  mint: string;
  realizedUsd: Num;
  unrealizedUsd: Num;
  avgBuyUsd: Num;
  avgSellUsd: Num;
  buys: number;
  sells: number;
  boughtUsd: Num;
  soldUsd: Num;
  /** Tokens bought and sold all time (total_buy_token_amount, total_sell_token_amount), so a sale of tokens the wallet
   * received rather than bought can be told apart (behavior.ts boughtAndSold). Absent in entries saved before Dec 12. */
  boughtAmount?: Num;
  soldAmount?: Num;
  symbol?: string; // as CoinGecko lists it (stranger-written: clean before showing)
};

/** One token from the batched onchain price call. */
export type TokenPrice = { priceUsd: number | null; change24hPct: number | null; marketCapUsd: number | null; volume24hUsd: number | null };

/** { data: { attributes: { token_prices, h24_price_change_percentage, market_cap_usd, h24_volume_usd } } }, keyed by address. */
export function parseTokenPrices24h(body: unknown): Record<string, TokenPrice> {
  const a = (body as { data?: { attributes?: Record<string, Record<string, unknown> | undefined> } })?.data?.attributes ?? {};
  const prices = a.token_prices ?? {};
  const out: Record<string, TokenPrice> = {};
  for (const mint of Object.keys(prices)) {
    const price = num(prices[mint]);
    out[mint] = {
      priceUsd: price !== null && price > 0 ? price : null,
      change24hPct: num(a.h24_price_change_percentage?.[mint]),
      marketCapUsd: num(a.market_cap_usd?.[mint]),
      volume24hUsd: num(a.h24_volume_usd?.[mint]),
    };
  }
  return out;
}

/** SOL from CoinGecko's main market data: its price and 24-hour change, each null when CoinGecko gives none. */
export type SolMarket = { priceUsd: Num; change24hPct: Num };

/**
 * /coins/markets?vs_currency=usd&ids=solana&price_change_percentage=24h: [{ id: "solana", current_price,
 * price_change_percentage_24h, price_change_percentage_24h_in_currency, ... }]. Only the row whose id is "solana"
 * counts. The 24-hour change is read the way why.ts reads it for a coin (in the currency asked for, else the plain one).
 */
export function parseSolMarket(body: unknown): SolMarket {
  const row = (Array.isArray(body) ? body : []).find((x): x is Record<string, unknown> => !!x && typeof x === "object" && (x as { id?: unknown }).id === "solana");
  return { priceUsd: num(row?.current_price), change24hPct: num(row?.price_change_percentage_24h_in_currency) ?? num(row?.price_change_percentage_24h) };
}

export type TokenMarket = {
  mint: string;
  symbol: string;
  name: string;
  priceUsd: Num;
  reserveUsd: Num;
  volume24hUsd: Num;
  marketCapUsd: Num;
  fdvUsd: Num;
  coinId: string | null;
  /**
   * Whether CoinGecko lists the token as a coin (core/spam.ts thinMarketReason): true with a coin id, false only when
   * tokens/multi says so (its coingecko_coin_id present and null), null when unknown (the field absent or not a usable
   * id). Absent in markets parsed before the field existed: unknown too.
   */
  coinListed?: boolean | null;
  topPool: string | null;
  /** The token's logo, for the page only: an https image on CoinGecko's or GeckoTerminal's own hosts, else null. */
  imageUrl?: string | null;
};

/** A logo URL the page may load: https, on CoinGecko's or GeckoTerminal's hosts (never a stranger's server). */
export function logoUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && /(^|\.)(coingecko\.com|geckoterminal\.com)$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

export type TokenInfo = {
  mint: string;
  gtScore: Num;
  mintAuthority: "yes" | "no" | "unknown";
  freezeAuthority: "yes" | "no" | "unknown";
  holderCount: Num;
  top10Pct: Num;
  developerAddress: string | null;
  coinId: string | null;
  categories?: string[]; // CoinGecko category ids for the token (gt_category_ids)
};

export type PoolStats = {
  pool: string;
  name: string;
  reserveUsd: Num;
  volume24hUsd: Num;
  change24hPct: Num;
  createdAt: string | null;
  lockedLiquidityPct: Num;
};

type JsonApi = { data?: unknown; included?: unknown[] };
const attrs = (x: unknown) => ((x as { attributes?: Record<string, unknown> })?.attributes ?? {}) as Record<string, unknown>;

// ----------------------------------------------------------------------------------------------- parsers (pure)

export function parseBalances(body: JsonApi): { totalValueUsd: Num; totalHoldings: number; holdings: Holding[] } {
  const a = attrs(body.data);
  const list = (a.balances as Record<string, unknown>[] | undefined) ?? [];
  return {
    totalValueUsd: num(a.total_value_usd),
    totalHoldings: Number(a.total_holdings ?? list.length),
    holdings: list
      .filter((b) => (b.network ?? "solana") === "solana")
      .map((b) => {
        const address = String(b.address);
        const native = address === NATIVE_SOL;
        return {
          mint: native ? WSOL_MINT : address,
          native,
          symbol: String(b.symbol ?? ""),
          name: String(b.name ?? ""),
          decimals: Number(b.decimals ?? 0),
          amount: num(b.balance),
          priceUsd: num(b.price_usd),
          valueUsd: num(b.value_usd),
          change24hPct: num(b.h24_price_change_percentage),
          reserveUsd: num(b.total_reserve_in_usd),
          coinId: (b.coingecko_coin_id as string | null) ?? null,
        };
      }),
  };
}

/** The wallet profit and loss asked for per call (one page). */
export const PNL_PER_PAGE = 300;
/** Orders of the profit and loss page other than the default (best realized first). */
export type PnlSort = "unrealized_pnl_usd_desc";

/**
 * CoinGecko's wallet profit and loss. Its `token_stats` come sorted by realized profit, best first, one page at a time,
 * and `total_tokens` says how many there are in all: `partial` is true when more tokens exist than came back (or, with
 * no count given, when a full page came back), so what was read is the wallet's best tokens, not all of them. Each
 * token's own figures are right either way; anything said about "all of them" (a win rate, an average loss) is not.
 */
export function parsePnl(body: JsonApi): { realizedUsd: Num; unrealizedUsd: Num; tokens: PnlEntry[]; totalTokens: number | null; partial: boolean } {
  const a = attrs(body.data);
  const list = (a.token_stats as Record<string, unknown>[] | undefined) ?? [];
  const total = num(a.total_tokens);
  return {
    totalTokens: total,
    partial: total !== null ? total > list.length : list.length >= PNL_PER_PAGE,
    realizedUsd: num(a.total_realized_pnl_usd),
    unrealizedUsd: num(a.total_unrealized_pnl_usd),
    tokens: list
      .filter((t) => (t.network ?? "solana") === "solana")
      .map((t) => ({
        mint: String(t.address),
        realizedUsd: num(t.realized_pnl_usd),
        unrealizedUsd: num(t.unrealized_pnl_usd),
        avgBuyUsd: num(t.average_buy_price_usd),
        avgSellUsd: num(t.average_sell_price_usd),
        buys: Number(t.total_buy_count ?? 0),
        sells: Number(t.total_sell_count ?? 0),
        boughtUsd: num(t.total_buy_usd),
        soldUsd: num(t.total_sell_usd),
        boughtAmount: num(t.total_buy_token_amount),
        soldAmount: num(t.total_sell_token_amount),
        ...(typeof t.symbol === "string" && t.symbol ? { symbol: t.symbol } : {}),
      })),
  };
}

/**
 * Whether tokens/multi says CoinGecko lists the token as a coin. Its answer names the field for every token it returns:
 * a coin id ("usd-coin") when listed, null when not (checked on GeckoTerminal's public API, Dec 12: DacityCoin null,
 * USDC "usd-coin"). Only that null means "not listed": a missing field or anything that is not a non-empty string is
 * unknown (null), and a token the lookup did not return has no market at all.
 */
export function coinListed(a: Record<string, unknown>): boolean | null {
  if (!Object.hasOwn(a, "coingecko_coin_id")) return null;
  const v = a.coingecko_coin_id;
  if (v === null) return false;
  return typeof v === "string" && v.length > 0 ? true : null;
}

export function parseTokensMulti(body: JsonApi): TokenMarket[] {
  const list = (body.data as unknown[] | undefined) ?? [];
  return list.map((t) => {
    const a = attrs(t);
    const pools = (t as { relationships?: { top_pools?: { data?: { id: string }[] } } }).relationships?.top_pools?.data ?? [];
    const top = pools[0]?.id ?? null;
    return {
      mint: String(a.address),
      symbol: String(a.symbol ?? ""),
      name: String(a.name ?? ""),
      priceUsd: num(a.price_usd),
      reserveUsd: num(a.total_reserve_in_usd),
      volume24hUsd: num((a.volume_usd as Record<string, unknown> | undefined)?.h24),
      marketCapUsd: num(a.market_cap_usd),
      fdvUsd: num(a.fdv_usd),
      coinId: (a.coingecko_coin_id as string | null) ?? null,
      coinListed: coinListed(a),
      topPool: top ? top.replace(/^solana_/, "") : null,
      imageUrl: logoUrl(a.image_url),
    };
  });
}

export function parseTokenInfo(body: JsonApi): TokenInfo {
  const a = attrs(body.data);
  const holders = (a.holders as { count?: unknown; distribution_percentage?: { top_10?: unknown } | null } | undefined) ?? {};
  const yn = (v: unknown) => (v === "yes" || v === "no" ? v : "unknown");
  return {
    mint: String(a.address),
    gtScore: num(a.gt_score),
    mintAuthority: yn(a.mint_authority),
    freezeAuthority: yn(a.freeze_authority),
    holderCount: num(holders.count),
    top10Pct: num(holders.distribution_percentage?.top_10),
    developerAddress: (a.developer_address as string | null) ?? null,
    coinId: (a.coingecko_coin_id as string | null) ?? null,
    categories: Array.isArray(a.gt_category_ids) ? (a.gt_category_ids as unknown[]).map(String) : [],
  };
}

export function parsePoolsMulti(body: JsonApi): PoolStats[] {
  const list = (body.data as unknown[] | undefined) ?? [];
  return list.map((p) => {
    const a = attrs(p);
    return {
      pool: String(a.address),
      name: String(a.name ?? ""),
      reserveUsd: num(a.reserve_in_usd),
      volume24hUsd: num((a.volume_usd as Record<string, unknown> | undefined)?.h24),
      change24hPct: num((a.price_change_percentage as Record<string, unknown> | undefined)?.h24),
      createdAt: (a.pool_created_at as string | null) ?? null,
      lockedLiquidityPct: num(a.locked_liquidity_percentage),
    };
  });
}

/** Candles: [unix seconds, open, high, low, close, volume usd], newest first as CoinGecko sends them. */
export function parseOhlcv(body: JsonApi): number[][] {
  const list = (attrs(body.data).ohlcv_list as number[][] | undefined) ?? [];
  return list.filter((c) => Array.isArray(c) && c.length >= 6);
}

/** One article from CoinGecko's /news. Titles are third-party text: callers clean them before showing or quoting. */
export type NewsItem = { title: string; url: string; postedAt: string | null; source: string; type: string; coinIds: string[] };

export function parseNews(body: unknown): NewsItem[] {
  const list = Array.isArray(body) ? body : (((body as { data?: unknown })?.data as unknown[] | undefined) ?? []);
  return list
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
    .map((a) => ({
      title: String(a.title ?? ""),
      url: String(a.url ?? ""),
      postedAt: (a.posted_at as string | null) ?? null,
      source: String(a.source_name ?? ""),
      type: String(a.type ?? ""),
      coinIds: Array.isArray(a.related_coin_ids) ? a.related_coin_ids.map(String) : [],
    }));
}

/**
 * One leg of a swap from the wallet trades endpoint. A swap routed through several pools comes back as several legs
 * with the same transaction hash; `kind` (buy or sell) is relative to the pool, not the wallet, so it is not kept: the
 * legs are grouped and netted per token instead (see behavior.ts). Native SOL is named by the wrapped SOL mint.
 */
export type TradeLeg = { tx: string; at: number; from: string; to: string; fromAmount: number; toAmount: number; fromPriceUsd: Num; toPriceUsd: Num };

const SOL_ALIASES = new Set([NATIVE_SOL, WSOL_MINT]);
const asMint = (a: unknown) => (SOL_ALIASES.has(String(a)) ? WSOL_MINT : String(a ?? ""));

/** { data: [{ attributes: { tx_hash, block_timestamp, from_token_address, ... } }], meta: { next_cursor } }. Anomalous legs and broken rows are dropped. */
export function parseWalletTrades(body: unknown): { legs: TradeLeg[]; nextCursor: string | null } {
  const b = body as { data?: unknown[]; meta?: { next_cursor?: unknown } };
  const legs: TradeLeg[] = [];
  for (const item of Array.isArray(b?.data) ? b.data : []) {
    const a = attrs(item);
    const at = Date.parse(String(a.block_timestamp ?? ""));
    const fromAmount = num(a.from_token_amount);
    const toAmount = num(a.to_token_amount);
    if (a.is_anomalous === true || !a.tx_hash || !Number.isFinite(at) || fromAmount === null || toAmount === null || fromAmount <= 0 || toAmount <= 0) continue;
    legs.push({ tx: String(a.tx_hash), at, from: asMint(a.from_token_address), to: asMint(a.to_token_address), fromAmount, toAmount, fromPriceUsd: num(a.price_from_in_usd), toPriceUsd: num(a.price_to_in_usd) });
  }
  const next = b?.meta?.next_cursor;
  return { legs, nextCursor: typeof next === "string" && next ? next : null };
}

// ----------------------------------------------------------------------------------------------- client

export class CoinGecko {
  constructor(
    private readonly key: string,
    private readonly log: CallLog,
    private readonly cache: JsonCache,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Any GET, for readers in other modules (investigations, real-world assets). Same logging, caching and limits. */
  request<T>(label: string, path: string, shownPath: string, params: Record<string, string | number> = {}, opts: { timeoutMs?: number; cacheTtl?: number; retries?: number } = {}) {
    return this.get<T>(label, path, shownPath, params, opts);
  }

  private get<T>(label: string, path: string, shownPath: string, params: Record<string, string | number> = {}, opts: { timeoutMs?: number; cacheTtl?: number; retries?: number } = {}) {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    const url = `${CG_BASE}${path}${qs ? `?${qs}` : ""}`;
    return fetchJson<T>(
      this.log,
      this.cache,
      {
        source: "coingecko",
        label,
        path: shownPath,
        url,
        init: { headers: { "x-cg-pro-api-key": this.key, accept: "application/json" } },
        timeoutMs: opts.timeoutMs,
        retries: opts.retries,
        cacheKey: opts.cacheTtl ? `cg:${path}?${qs}` : undefined,
        cacheTtl: opts.cacheTtl,
      },
      this.fetchImpl,
    );
  }

  async walletBalances(wallet: string) {
    // Slow (about 20 s in our checks), so callers treat it as optional extra detail.
    const r = await this.get<JsonApi>("what your wallet holds, priced", `/onchain/wallets/${wallet}/balances`, "/onchain/wallets/{address}/balances", { networks: "solana" }, { timeoutMs: 30_000, retries: 0 });
    return { ...parseBalances(r.data), call: r.call };
  }

  /**
   * One page of the wallet's profit and loss: best realized first by default; `sort` "unrealized_pnl_usd_desc" puts the
   * tokens still held first (the second call a look makes on a busy wallet, look.ts).
   */
  async walletPnl(wallet: string, sort?: PnlSort) {
    const params: Record<string, string | number> = { networks: "solana", per_page: PNL_PER_PAGE, ...(sort ? { sort } : {}) };
    const label = sort ? "your profit and loss per token, the ones still held first" : "your profit and loss per token";
    const r = await this.get<JsonApi>(label, `/onchain/wallets/${wallet}/pnl`, "/onchain/wallets/{address}/pnl", params, { timeoutMs: 20_000 });
    return { ...parsePnl(r.data), call: r.call };
  }

  /**
   * The wallet's own swaps between two dates (ISO days, at most 30 days apart), newest first, following the cursor for
   * at most `maxPages` pages of 300 (1 credit each). Not cached: a wallet's trades are read for its owner, or
   * read-only for an example wallet, at most once a day. `complete` is false when pages were left unread (or a later
   * page failed), so the caller knows the trades read reach back only to the oldest one returned. A failed first page
   * throws.
   */
  async walletTrades(wallet: string, from: string, to: string, maxPages: number): Promise<{ legs: TradeLeg[]; calls: CallRecord[]; complete: boolean }> {
    const legs: TradeLeg[] = [];
    const calls: CallRecord[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const params: Record<string, string | number> = { per_page: 300, from, to, ...(cursor ? { cursor } : {}) };
      let r: { data: unknown; call: CallRecord };
      try {
        r = await this.get<unknown>(`your trades, page ${page + 1}`, `/onchain/networks/solana/wallets/${wallet}/trades`, "/onchain/networks/solana/wallets/{address}/trades", params, { timeoutMs: 20_000 });
      } catch (e) {
        const rec = (e as { record?: CallRecord }).record;
        if (rec) calls.push(rec);
        if (page === 0) throw e;
        return { legs, calls, complete: false };
      }
      calls.push(r.call);
      const p = parseWalletTrades(r.data);
      legs.push(...p.legs);
      cursor = p.nextCursor;
      if (!cursor) return { legs, calls, complete: true };
    }
    return { legs, calls, complete: false };
  }

  /** Market data for up to 30 tokens per call; returns what it fetched and which mints it left out. */
  async tokensMulti(mints: string[], maxCalls = 25): Promise<{ tokens: TokenMarket[]; calls: CallRecord[]; leftOut: string[] }> {
    const unique = [...new Set(mints)];
    const batches: string[][] = [];
    for (let i = 0; i < unique.length && batches.length < maxCalls; i += 30) batches.push(unique.slice(i, i + 30));
    const leftOut = unique.slice(batches.length * 30);
    const results = await Promise.allSettled(
      batches.map((b) =>
        this.get<JsonApi>(`prices and liquidity for ${b.length} tokens`, `/onchain/networks/solana/tokens/multi/${b.join(",")}`, "/onchain/networks/solana/tokens/multi/{addresses}", { include: "top_pools" }, { cacheTtl: 120 }),
      ),
    );
    const tokens: TokenMarket[] = [];
    const calls: CallRecord[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        tokens.push(...parseTokensMulti(r.value.data));
        calls.push(r.value.call);
      } else {
        leftOut.push(...batches[i]);
        const rec = (r.reason as { record?: CallRecord }).record;
        if (rec) calls.push(rec);
      }
    });
    return { tokens, calls, leftOut };
  }

  /**
   * Price, 24-hour change, market cap and 24-hour volume for up to 100 tokens per call (1 credit each), from the
   * batched onchain price endpoint. Not SOL's 24-hour change: for wrapped SOL's mint this endpoint can answer with some
   * pool's own figure, so SOL's change is read from solPriceUsd only.
   */
  async tokenPrices(mints: string[], maxCalls = 2): Promise<{ prices: Record<string, TokenPrice>; calls: CallRecord[] }> {
    const unique = [...new Set(mints)];
    const batches: string[][] = [];
    for (let i = 0; i < unique.length && batches.length < maxCalls; i += 100) batches.push(unique.slice(i, i + 100));
    const results = await Promise.allSettled(
      batches.map((b) =>
        this.get<unknown>(
          `price and 24-hour change for ${b.length} token${b.length > 1 ? "s" : ""}`,
          `/onchain/simple/networks/solana/token_price/${b.join(",")}`,
          "/onchain/simple/networks/solana/token_price/{addresses}",
          { include_24hr_price_change: "true", include_market_cap: "true", include_24hr_vol: "true" },
          { cacheTtl: 60 },
        ),
      ),
    );
    const prices: Record<string, TokenPrice> = {};
    const calls: CallRecord[] = [];
    for (const r of results) {
      if (r.status === "fulfilled") {
        Object.assign(prices, parseTokenPrices24h(r.value.data));
        calls.push(r.value.call);
      } else {
        const rec = (r.reason as { record?: CallRecord }).record;
        if (rec) calls.push(rec);
      }
    }
    return { prices, calls };
  }

  async tokenInfo(mint: string) {
    const r = await this.get<JsonApi>("safety details for one token", `/onchain/networks/solana/tokens/${mint}/info`, "/onchain/networks/solana/tokens/{address}/info", {}, { cacheTtl: 3600 });
    return { info: parseTokenInfo(r.data), call: r.call };
  }

  async poolsMulti(pools: string[]) {
    const list = [...new Set(pools)].slice(0, 30);
    const r = await this.get<JsonApi>(`liquidity and volume for ${list.length} pools`, `/onchain/networks/solana/pools/multi/${list.join(",")}`, "/onchain/networks/solana/pools/multi/{addresses}", {}, { cacheTtl: 120 });
    return { pools: parsePoolsMulti(r.data), call: r.call };
  }

  async poolOhlcv(pool: string, timeframe: "hour" | "day" = "hour", limit = 48) {
    const r = await this.get<JsonApi>(`price candles for one pool (${timeframe})`, `/onchain/networks/solana/pools/${pool}/ohlcv/${timeframe}`, `/onchain/networks/solana/pools/{pool}/ohlcv/${timeframe}`, { aggregate: 1, limit, currency: "usd" }, { cacheTtl: 900 });
    return { candles: parseOhlcv(r.data), call: r.call };
  }

  /**
   * SOL's price and its 24-hour change from CoinGecko's main market data for the coin `solana` (/coins/markets, 1
   * credit, the same as the /simple/price call it replaced). Never from the onchain price call: for wrapped SOL that one
   * can answer with some pool's own figure (one Dec 8 gave +0.47% while SOL fell about 2.9%).
   */
  async solPriceUsd(): Promise<SolMarket & { call: CallRecord }> {
    const r = await this.get<unknown>("the price of SOL", "/coins/markets", "/coins/markets", { vs_currency: "usd", ids: "solana", price_change_percentage: "24h" }, { cacheTtl: 60 });
    return { ...parseSolMarket(r.data), call: r.call };
  }

  /** Latest CoinGecko news for up to 3 coins (Analyst plan), one call per coin id, cached for 15 minutes. */
  async news(coinIds: string[], perPage = 5): Promise<{ articles: NewsItem[]; calls: CallRecord[] }> {
    const ids = [...new Set(coinIds.filter(Boolean))].slice(0, 3);
    const results = await Promise.allSettled(
      ids.map((id) => this.get<unknown>(`news about ${id}`, "/news", "/news", { coin_id: id, per_page: perPage, type: "news", language: "en" }, { cacheTtl: 900 })),
    );
    const articles: NewsItem[] = [];
    const calls: CallRecord[] = [];
    for (const r of results) {
      if (r.status === "fulfilled") {
        articles.push(...parseNews(r.value.data));
        calls.push(r.value.call);
      } else {
        const rec = (r.reason as { record?: CallRecord }).record;
        if (rec) calls.push(rec);
      }
    }
    return { articles, calls };
  }
}
