// SOL's 24-hour change comes from CoinGecko's main market data for the coin `solana` (/coins/markets), never from the
// onchain price call's figure for wrapped SOL, which on Dec 8 was some pool's own (+0.47% while SOL fell about 2.9%).
// When the main call fails or has no figure, SOL's change is unknown (null): the row, the wallet's day change and the
// figure the whys compare with all leave it out rather than show a wrong number.
import { describe, expect, it } from "vitest";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko, parseSolMarket } from "../src/core/cg";
import type { Helius } from "../src/core/helius";
import { briefFacts, templateLines, type BriefInput } from "../src/core/brief";
import { WHY_VERSION } from "../src/core/whyFresh";
import { look } from "../src/core/look";
import { buildPortfolio, holdingRows, solChange24h, WSOL } from "../src/core/portfolio";
import type { WalletSnapshot } from "../src/core/types";
import { JUP, WIF, snapshot } from "./support/wallet";

const WALLET = "HYe4vSaEGqQKnDrxWDrk3o5H2gznv7qtij5G6NNG8WHd";
/** The Dec 8 answers: the onchain call's figure for wrapped SOL, and CoinGecko's main market data for SOL. */
const ONCHAIN = { price: "60.06", change: "0.4701724188" };
const MAIN = { id: "solana", symbol: "sol", name: "Solana", current_price: 60.33, price_change_percentage_24h: -2.87, price_change_percentage_24h_in_currency: -2.9 };

type Answer = { status: number; body: unknown };
/** A CoinGecko that answers by path; `markets` is the /coins/markets answer. Remembers every URL. */
function fakeCg(markets: Answer) {
  const urls: URL[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url);
    const p = url.pathname.replace("/api/v3", "");
    const reply = (a: Answer) => new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
    if (p === "/coins/markets") return reply(markets);
    if (p.startsWith("/onchain/simple/networks/solana/token_price/")) {
      const mints = decodeURIComponent(p.split("/").pop()!).split(",");
      const prices: Record<string, string> = {};
      const change: Record<string, string> = {};
      for (const m of mints) {
        if (m === WSOL) [prices[m], change[m]] = [ONCHAIN.price, ONCHAIN.change];
        if (m === JUP.mint) [prices[m], change[m]] = ["0.5", "10"];
      }
      return reply({ status: 200, body: { data: { attributes: { token_prices: prices, h24_price_change_percentage: change, market_cap_usd: {}, h24_volume_usd: {} } } } });
    }
    if (/\/onchain\/wallets\/[^/]+\/pnl$/.test(p)) return reply({ status: 200, body: { data: { attributes: { token_stats: [] } } } });
    if (p.startsWith("/onchain/networks/solana/tokens/multi/")) return reply({ status: 200, body: { data: [] } });
    return reply({ status: 404, body: { error: "no route" } });
  }) as typeof fetch;
  const log = new CallLog(5);
  return { cg: new CoinGecko("test-key", log, noCache, fetchImpl), log, urls };
}

/** Helius with 2 SOL and no token accounts. */
const helius = {
  tokenAccounts: async () => ({ accounts: [], calls: [] }),
  solBalance: async () => ({ lamports: 2_000_000_000, call: { id: "hel-1" } }),
} as unknown as Helius;

describe("SOL's price and 24-hour change from CoinGecko's main market data", () => {
  it("reads the solana row: the change in the currency asked for, else the plain one; nothing from another row", () => {
    expect(parseSolMarket([MAIN])).toEqual({ priceUsd: 60.33, change24hPct: -2.9 });
    expect(parseSolMarket([{ ...MAIN, price_change_percentage_24h_in_currency: null }])).toEqual({ priceUsd: 60.33, change24hPct: -2.87 });
    expect(parseSolMarket([{ id: "solana", current_price: 60.33 }])).toEqual({ priceUsd: 60.33, change24hPct: null });
    // Another coin's row (and a row with no id) is never read as SOL's.
    expect(parseSolMarket([{ ...MAIN, id: "wrapped-solana" }, { ...MAIN, id: undefined }])).toEqual({ priceUsd: null, change24hPct: null });
    for (const odd of [null, {}, "x", [null, 3, "solana"], { solana: { usd: 60 } }]) expect(parseSolMarket(odd)).toEqual({ priceUsd: null, change24hPct: null });
    expect(parseSolMarket([{ ...MAIN, price_change_percentage_24h_in_currency: "NaN", price_change_percentage_24h: Number.POSITIVE_INFINITY }]).change24hPct).toBeNull();
  });

  it("is one /coins/markets call for ids=solana (1 credit, as /simple/price was), under the same label", async () => {
    const { cg, log, urls } = fakeCg({ status: 200, body: [MAIN] });
    const r = await cg.solPriceUsd();
    expect(r).toMatchObject({ priceUsd: 60.33, change24hPct: -2.9 });
    expect(urls).toHaveLength(1);
    expect(urls[0].pathname).toBe("/api/v3/coins/markets");
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ vs_currency: "usd", ids: "solana", price_change_percentage: "24h" });
    expect(log.records).toEqual([expect.objectContaining({ label: "the price of SOL", path: "/coins/markets", status: 200, credits: 1 })]);
    expect(r.call.id).toBe(log.records[0].id);
  });
});

describe("a look: SOL's change is the main market figure, never the onchain one", () => {
  it("onchain +0.47, main market -2.9: the snapshot, SOL's row, the day change and the figure the whys use all say -2.9", async () => {
    const { cg, log } = fakeCg({ status: 200, body: [MAIN] });
    const { snapshot: s, problems } = await look(WALLET, { helius, cg, log });
    expect(problems).toEqual([]);
    expect(s.prices?.[WSOL]?.change24hPct).toBeCloseTo(0.47, 2); // still read, for a fallback price only
    expect(s.solUsd).toBe(60.33);
    expect(s.solChange24hPct).toBe(-2.9);
    const sol = holdingRows(s).find((r) => r.native)!;
    expect(sol).toMatchObject({ mint: WSOL, amount: 2, priceUsd: 60.33, valueUsd: 120.66, change24hPct: -2.9 });
    expect(buildPortfolio(s).change24hPct).toBe(-2.9); // SOL is the only holding: the day change is SOL's
    expect(solChange24h(s)).toBe(-2.9); // agent.ts passes this to explainHolding as solChangePct
  });

  it("the main market call fails: SOL's change is unknown, never +0.47; its price falls back as before", async () => {
    const { cg, log } = fakeCg({ status: 400, body: { error: "bad request" } });
    const { snapshot: s, problems } = await look(WALLET, { helius, cg, log });
    expect(problems).toEqual(["SOL price: the price of SOL: 400"]);
    expect(s.solUsd).toBeNull();
    expect(s.solChange24hPct).toBeNull();
    const sol = holdingRows(s).find((r) => r.native)!;
    expect(sol.change24hPct).toBeNull();
    expect(sol.priceUsd).toBe(60.06); // the onchain price, as before this change (report: unchanged)
    const p = buildPortfolio(s);
    expect(p.valueUsd).toBe(120.12);
    expect(p.change24hPct).toBeNull(); // nothing else with a change: no day change at all, never SOL's +0.47
    expect(solChange24h(s)).toBeNull();
  });

  it("the main market call answers without a 24-hour change: unknown too", async () => {
    const { cg, log } = fakeCg({ status: 200, body: [{ id: "solana", current_price: 60.33 }] });
    const { snapshot: s } = await look(WALLET, { helius, cg, log });
    expect(s.solUsd).toBe(60.33);
    expect(s.solChange24hPct).toBeNull();
    expect(holdingRows(s).find((r) => r.native)!.change24hPct).toBeNull();
    expect(solChange24h(s)).toBeNull();
  });
});

describe("the day change with SOL's change unknown, and a snapshot without the field", () => {
  /** 2 SOL at $100 (1.5 native + 0.5 wrapped) and 1,000 JUP at $0.50 (+10%); the onchain call says SOL +0.47%. */
  function wallet(): WalletSnapshot {
    const s = snapshot(
      [
        { label: "jup", mint: JUP.mint, amount: 1_000_000_000n, decimals: 6 },
        { label: "wsol", mint: WSOL, native: true, amount: 500_000_000n, decimals: 9 },
      ],
      { markets: [{ ...JUP, priceUsd: 0.5 }], solUsd: 100 },
    );
    s.prices = {
      [WSOL]: { priceUsd: 99.5, change24hPct: 0.47, marketCapUsd: null, volume24hUsd: null },
      [JUP.mint]: { priceUsd: 0.5, change24hPct: 10, marketCapUsd: null, volume24hUsd: null },
    };
    return s;
  }

  it("with SOL -2.9: SOL's row says -2.9 and the day change weighs SOL at -2.9", () => {
    const s = { ...wallet(), solChange24hPct: -2.9 };
    const p = buildPortfolio(s);
    expect(p.holdings.find((h) => h.native)!.change24hPct).toBe(-2.9);
    // 24 h ago: SOL 200 / 0.971 + JUP 500 / 1.10 = 205.97 + 454.55 = 660.52; now 700 → +5.98%.
    expect(p.change24hPct).toBeCloseTo(((200 + 500) / (200 / 0.971 + 500 / 1.1) - 1) * 100, 1);
    expect(p.change24hPct).toBe(5.98);
  });

  it("a snapshot made before the field existed (no solChange24hPct): SOL's change is unknown, so the wallet has no day change, never +0.47", () => {
    const s = wallet();
    expect("solChange24hPct" in s).toBe(false);
    const p = buildPortfolio(s);
    const sol = p.holdings.find((h) => h.native)!;
    expect(sol).toMatchObject({ priceUsd: 100, valueUsd: 200, change24hPct: null });
    // Not JUP's +10% alone: a day figure that left SOL out would be read as the whole wallet's.
    expect(p.change24hPct).toBeNull();
    expect(solChange24h(s)).toBeNull();
    // Null (the call failed) reads the same.
    expect(buildPortfolio({ ...s, solChange24hPct: null }).change24hPct).toBeNull();
  });

  it("the reviewer's case: $950 of SOL with its change unknown and $50 of JUP +40%: no day change (never +40%), and the summary says only what it knows", () => {
    const s = snapshot([{ label: "jup", mint: JUP.mint, amount: 100_000_000n, decimals: 6 }], { markets: [{ ...JUP, priceUsd: 0.5 }], solUsd: 100 });
    s.solLamports = 9_500_000_000;
    s.prices = {
      [WSOL]: { priceUsd: 100, change24hPct: 0.47, marketCapUsd: null, volume24hUsd: null },
      [JUP.mint]: { priceUsd: 0.5, change24hPct: 40, marketCapUsd: null, volume24hUsd: null },
    };
    const p = buildPortfolio(s);
    expect(p.valueUsd).toBe(1000);
    expect(p.holdings.map((h) => [h.symbol, h.valueUsd, h.change24hPct])).toEqual([
      ["SOL", 950, null],
      ["JUP", 50, 40],
    ]);
    expect(p.change24hPct).toBeNull();
    // The summary: nothing about SOL, never a day figure. Dec 12: no total line (the page shows it), and JUP's line only
    // with a reason found; with one, it is JUP's own (true: JUP's known gain).
    const input: BriefInput = { now: p, rows: holdingRows(s), then: null, since: null, ordersTripped: [], cleanup: null, at: s.asOf, viewer: "other" };
    expect(templateLines(input)).toEqual([]);
    const jupWhy = { v: WHY_VERSION, mint: JUP.mint, at: s.asOf, windowMinutes: 1440, changePct: 40, verdict: "Big buys outweighed big sells.", also: [], checked: [], callIds: [] };
    expect(templateLines({ ...input, whys: { [JUP.mint]: jupWhy } })).toEqual(["JUP rose 40% over the last day, adding $14.29 to this wallet. Big buys outweighed big sells."]);
    const facts = briefFacts(input).facts.map((f) => f.label);
    expect(facts.some((l) => /over 24 hours, from each one's 24-hour price change/.test(l))).toBe(false);
    // The same wallet with SOL's change known (-2.9): the day change is back, SOL weighed in.
    expect(buildPortfolio({ ...s, solChange24hPct: -2.9 }).change24hPct).toBe(Math.round(((1000 / (950 / 0.971 + 50 / 1.4) - 1) * 100) * 100) / 100);
  });

  it("another holding without a change is still simply left out of both sides (unchanged): SOL known, JUP known, WIF with none", () => {
    const s = snapshot(
      [
        { label: "jup", mint: JUP.mint, amount: 1_000_000_000n, decimals: 6 },
        { label: "wif", mint: WIF.mint, amount: 100_000_000n, decimals: 6 },
      ],
      { markets: [{ ...JUP, priceUsd: 0.5 }, { ...WIF, priceUsd: 1 }], solUsd: 100 },
    );
    s.solChange24hPct = -2.9;
    s.prices = { [JUP.mint]: { priceUsd: 0.5, change24hPct: 10, marketCapUsd: null, volume24hUsd: null } };
    const p = buildPortfolio(s);
    expect(p.holdings.find((h) => h.mint === WIF.mint)).toMatchObject({ valueUsd: 100, change24hPct: null });
    // SOL $150 at -2.9% and JUP $500 at +10%; WIF's $100 is in neither side.
    expect(p.change24hPct).toBe(Math.round(((650 / (150 / 0.971 + 500 / 1.1) - 1) * 100) * 100) / 100);
  });
});
