// GET /api/trade/price: the Trade tab's fresh price for one of the signed-in owner's own tokens. Owner only, holders only,
// an hourly limit, the watcher's price first (free), else one CoinGecko price call cached 60 s (1 credit, none on a hit),
// and nothing from CoinGecko once the day's data budget is spent. Every failure answers "no price", never an error the
// page must handle, so the tab keeps the last look's price. The Trade tab's choice between that and the fresh price too.
import { describe, expect, it } from "vitest";
import { CallLog, type JsonCache } from "../src/core/calls";
import { CoinGecko } from "../src/core/cg";
import { tradePriceAnswer, WATCH_PRICE_MAX_AGE_MS, type TradePriceDeps } from "../src/worker/tradePrice";
import { freshestPrice, keepNewer, priceLine } from "../src/web/ui/TradePanel";
import { addr } from "./support/wallet";

const OWNER = addr("owner");
const NOS = addr("mint:NOS");
const OTHER = addr("mint:OTHER");
const plain = (s: string) => s.replace(/ /g, " ");

function memCache(): JsonCache & { size: () => number } {
  const m = new Map<string, { value: unknown; at: string }>();
  return { get: async (k) => m.get(k) ?? null, put: async (k, value) => void m.set(k, { value, at: new Date().toISOString() }), size: () => m.size };
}

/** CoinGecko's batched onchain price answer for one token, as the watcher and tokenPrices read it. */
const priceBody = (mint: string, price: string) => ({ data: { id: "x", type: "simple_token_price", attributes: { token_prices: { [mint]: price }, h24_price_change_percentage: {}, market_cap_usd: {}, h24_volume_usd: {} } } });

function setup(o: { held?: string[]; watched?: { priceUsd: number; at: number } | null; budgetFull?: boolean; limitOut?: boolean; cgPrice?: string | null; cgStatus?: number; cache?: JsonCache } = {}) {
  const calls = { cg: 0, take: 0, watched: [] as number[], recorded: [] as number[] };
  const fetchImpl = (async (u: string) => {
    calls.cg++;
    expect(String(u)).toContain("/onchain/simple/networks/solana/token_price/");
    if (o.cgStatus && o.cgStatus !== 200) return new Response("no", { status: o.cgStatus });
    return new Response(JSON.stringify(priceBody(NOS, o.cgPrice ?? "0.2811")), { status: 200 });
  }) as unknown as typeof fetch;
  const fresh = () => {
    const log = new CallLog(1);
    const deps: TradePriceDeps = {
      take: async () => {
        calls.take++;
        return o.limitOut ? new Response(JSON.stringify({ error: "limit" }), { status: 429 }) : null;
      },
      held: async (mint) => (o.held ?? [NOS]).includes(mint),
      watched: async (_mint, maxAgeMs) => {
        calls.watched.push(maxAgeMs);
        return o.watched ?? null;
      },
      budgetFull: async () => o.budgetFull === true,
      cg: new CoinGecko("k", log, o.cache ?? memCache(), fetchImpl),
      log,
      record: async (credits) => void calls.recorded.push(credits),
    };
    return deps;
  };
  return { calls, fresh };
}

describe("GET /api/trade/price", () => {
  it("signed out: 401, and nothing is taken, read or called", async () => {
    const s = setup();
    const r = await tradePriceAnswer(null, NOS, s.fresh());
    expect(r).toEqual({ status: 401, body: { error: "sign in first" } });
    expect(s.calls).toEqual({ cg: 0, take: 0, watched: [], recorded: [] });
  });

  it("no token, or not an address: 400", async () => {
    const s = setup();
    for (const m of [null, "", "not-a-mint", "0OIl".repeat(10)]) expect(await tradePriceAnswer(OWNER, m, s.fresh())).toMatchObject({ status: 400 });
    expect(s.calls.cg + s.calls.take).toBe(0);
  });

  it("a token you don't hold: 403, no price and no CoinGecko call (not a free price lookup)", async () => {
    const s = setup({ held: [NOS] });
    expect(await tradePriceAnswer(OWNER, OTHER, s.fresh())).toEqual({ status: 403, body: { error: "only the price of a token you hold" } });
    expect(s.calls.cg).toBe(0);
    expect(s.calls.watched).toEqual([]);
  });

  it("over the hourly limit: the 429 as it is, before anything is read", async () => {
    const s = setup({ limitOut: true });
    const r = await tradePriceAnswer(OWNER, NOS, s.fresh());
    expect("refused" in r && r.refused.status).toBe(429);
    expect(s.calls.cg).toBe(0);
    expect(s.calls.watched).toEqual([]);
  });

  it("a watcher price: that price and its own time, 0 credits, no CoinGecko call", async () => {
    const at = Date.parse("2026-12-15T13:59:30Z");
    const s = setup({ watched: { priceUsd: 0.2799, at } });
    expect(await tradePriceAnswer(OWNER, NOS, s.fresh())).toEqual({ status: 200, body: { priceUsd: 0.2799, at: "2026-12-15T13:59:30.000Z", source: "watch" } });
    expect(s.calls.watched).toEqual([WATCH_PRICE_MAX_AGE_MS]); // at most 2 minutes old
    expect(WATCH_PRICE_MAX_AGE_MS).toBe(120_000);
    expect(s.calls.cg).toBe(0);
    expect(s.calls.recorded.reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("a watcher that fails or has a broken price: CoinGecko is asked instead", async () => {
    const s = setup({ watched: { priceUsd: 0, at: Date.now() } });
    expect(await tradePriceAnswer(OWNER, NOS, s.fresh())).toMatchObject({ status: 200, body: { priceUsd: 0.2811, source: "coingecko" } });
    const t = setup();
    const deps = t.fresh();
    deps.watched = async () => {
      throw new Error("watcher down");
    };
    expect(await tradePriceAnswer(OWNER, NOS, deps)).toMatchObject({ status: 200, body: { priceUsd: 0.2811, source: "coingecko" } });
  });

  it("no watcher price: one CoinGecko call, 1 credit recorded, its price and when it came", async () => {
    const s = setup();
    const before = Date.now();
    const r = await tradePriceAnswer(OWNER, NOS, s.fresh());
    expect(r).toMatchObject({ status: 200, body: { priceUsd: 0.2811, source: "coingecko" } });
    const at = Date.parse((r as { body: { at: string } }).body.at);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(s.calls.cg).toBe(1);
    expect(s.calls.recorded).toEqual([1]);
  });

  it("the same token within the cache's 60 s: no new call, 0 credits, and the time CoinGecko gave it (not now)", async () => {
    const cache = memCache();
    const s = setup({ cache });
    const first = (await tradePriceAnswer(OWNER, NOS, s.fresh())) as { body: { at: string } };
    expect(cache.size()).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    const second = await tradePriceAnswer(OWNER, NOS, s.fresh());
    expect(second).toEqual({ status: 200, body: { priceUsd: 0.2811, at: first.body.at, source: "coingecko" } });
    expect(s.calls.cg).toBe(1);
    expect(s.calls.recorded).toEqual([1, 0]);
  });

  it("the day's data budget spent: no price and no CoinGecko call", async () => {
    const s = setup({ budgetFull: true });
    expect(await tradePriceAnswer(OWNER, NOS, s.fresh())).toEqual({ status: 200, body: { priceUsd: null, at: null, source: null } });
    expect(s.calls.cg).toBe(0);
  });

  it("the budget spent but a watcher price: the watcher's (it costs nothing)", async () => {
    const s = setup({ budgetFull: true, watched: { priceUsd: 0.28, at: Date.now() } });
    expect(await tradePriceAnswer(OWNER, NOS, s.fresh())).toMatchObject({ status: 200, body: { priceUsd: 0.28, source: "watch" } });
  });

  it("CoinGecko fails, or has no price for it: no price (never $0), not an error", async () => {
    for (const o of [{ cgStatus: 400 }, { cgPrice: "0" }, { cgPrice: "x" }]) {
      const s = setup(o);
      expect(await tradePriceAnswer(OWNER, NOS, s.fresh())).toEqual({ status: 200, body: { priceUsd: null, at: null, source: null } });
    }
  });

  it("a scaled token (shown at twice its raw amount): CoinGecko's price is per shown token and passes through unchanged", async () => {
    // The wallet row is valued at the shown amount times CoinGecko's price (portfolio.ts), and the quote's cap check
    // uses the same price per shown token (trade.ts tradeGap), so no scale is applied here.
    const s = setup({ cgPrice: "10" });
    expect(await tradePriceAnswer(OWNER, NOS, s.fresh())).toMatchObject({ status: 200, body: { priceUsd: 10, source: "coingecko" } });
  });
});

describe("the Trade tab's choice of price", () => {
  const LOOK = { priceUsd: 0.2744, at: "2026-12-15T13:54:00.000Z" };
  const NOW = Date.parse("2026-12-15T14:00:00Z");

  it("no fresh price (not asked yet, failed, refused or none): the last look's price and age, exactly as before", () => {
    for (const f of [null, undefined, { priceUsd: null, at: null }, { priceUsd: 0, at: "2026-12-15T13:59:59Z" }, { priceUsd: 0.3, at: null }, { priceUsd: 0.3, at: "nonsense" }]) {
      expect(freshestPrice(LOOK, f)).toBe(LOOK);
    }
    const p = freshestPrice(LOOK, null);
    expect(plain(priceLine({ symbol: "NOS", priceUsd: p.priceUsd }, p.at, NOW))).toBe("NOS price $0.2744 (6 min ago)");
  });

  it("a fresh price newer than the look: that price, with its own age", () => {
    const p = freshestPrice(LOOK, { priceUsd: 0.2811, at: "2026-12-15T13:59:50.000Z" });
    expect(plain(priceLine({ symbol: "NOS", priceUsd: p.priceUsd }, p.at, NOW))).toBe("NOS price $0.2811 (10 s ago)");
    const n = freshestPrice(LOOK, { priceUsd: 0.2811, at: new Date(NOW).toISOString() });
    expect(plain(priceLine({ symbol: "NOS", priceUsd: n.priceUsd }, n.at, NOW))).toBe("NOS price $0.2811 (just now)");
    const q = freshestPrice(LOOK, { priceUsd: 0.2811, at: "2026-12-15T13:58:00.000Z" });
    expect(plain(priceLine({ symbol: "NOS", priceUsd: q.priceUsd }, q.at, NOW))).toBe("NOS price $0.2811 (2 min ago)");
  });

  it("a fresh price older than the look (a look just ran): the look's", () => {
    expect(freshestPrice(LOOK, { priceUsd: 0.29, at: "2026-12-15T13:50:00.000Z" })).toBe(LOOK);
  });

  it("no price in the look but a fresh one: the fresh one; neither: no price, never $0", () => {
    const none = { priceUsd: null, at: LOOK.at };
    expect(freshestPrice(none, { priceUsd: 0.2811, at: "2026-12-15T13:50:00.000Z" }).priceUsd).toBe(0.2811);
    const p = freshestPrice(none, null);
    expect(plain(priceLine({ symbol: "NOS", priceUsd: p.priceUsd }, p.at, NOW))).toBe("No price for NOS right now");
  });

  it("keeps the newest fresh price whichever answer comes last (the route, then a quote, or the other way round)", () => {
    const route = { priceUsd: 0.28, at: "2026-12-15T13:59:00.000Z" };
    const quote = { priceUsd: 0.281, at: "2026-12-15T13:59:40.000Z" };
    expect(keepNewer(keepNewer(null, route), quote)).toEqual(quote);
    expect(keepNewer(keepNewer(null, quote), route)).toEqual(quote);
    expect(keepNewer(route, null)).toBe(route);
    expect(keepNewer(route, { priceUsd: null, at: null })).toBe(route);
  });

  it("a fresh price dated well ahead of this device's clock is not used and does not block a later one", () => {
    const ahead = { priceUsd: 0.3, at: new Date(Date.now() + 10 * 60_000).toISOString() };
    const route = { priceUsd: 0.28, at: "2026-12-15T13:59:00.000Z" };
    expect(freshestPrice(LOOK, ahead)).toBe(LOOK);
    expect(keepNewer(null, ahead)).toBe(null);
    expect(keepNewer(route, ahead)).toBe(route);
    const soon = { priceUsd: 0.3, at: new Date(Date.now() + 30_000).toISOString() };
    expect(freshestPrice(LOOK, soon)).toBe(soon); // a little ahead (clocks differ by seconds) is still used
  });
});
