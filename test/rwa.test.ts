import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CallLog, noCache, type JsonCache } from "../src/core/calls";
import { CoinGecko } from "../src/core/cg";
import { rwa, usMarketState } from "../src/core/detectors/rwa";
import { checkProposal } from "../src/core/policy";
import { buildRwaIndex, matchRwa, parseIssuer, parseIssuersList, parseRwaAsset, parseRwaList, premiumPct, rwaFor, rwaIndex, rwaLookup, type RwaDetail, type RwaIssuer } from "../src/core/rwa";
import { DEFAULT_THRESHOLDS as T, type Candidate, type WalletSnapshot } from "../src/core/types";
import { market, snapshot } from "./support/wallet";

const REC = JSON.parse(readFileSync(new URL("./fixtures/rwa-recorded.json", import.meta.url), "utf8"));
const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB"; // Tesla xStock on Solana
const TSLAON = "KeGv7bsfR4MheC1CkmnAVceoApjrkvBhHYjWb67ondo"; // Tesla (Ondo Tokenized Stock)
const TSLA_BP = "TSLAqBbv4CNCnzWFeB7LmydAyEiNMJtve7DYKLpdK4S"; // Tesla (Backpack Securities)

const recordedIssuers = (): RwaIssuer[] => Object.values(REC.issuers).map((b) => parseIssuer(b)!);
const recordedList = () => parseRwaList(REC.list);

/** A CoinGecko reader whose fetch answers from recorded and synthetic bodies by path. */
function fakeCg(routes: Record<string, unknown | ((url: URL) => unknown)>, cache: JsonCache = noCache) {
  const log = new CallLog(5);
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v3/, "");
    seen.push(path + url.search);
    const r = routes[path];
    if (r === undefined) return new Response("not found", { status: 404 });
    const body = typeof r === "function" ? (r as (u: URL) => unknown)(url) : r;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { cg: new CoinGecko("test-key", log, cache, fetchImpl), log, seen };
}

const indexRoutes = () => ({
  "/rwas/issuers/list": REC.issuersList,
  "/rwas/list": REC.list,
  ...Object.fromEntries(Object.entries(REC.issuers).map(([id, body]) => [`/rwas/issuers/${id}`, body])),
});

function memoryCache(): JsonCache & { ttls: number[] } {
  const m = new Map<string, { value: unknown; at: string }>();
  const ttls: number[] = [];
  return {
    ttls,
    get: async (k) => m.get(k) ?? null,
    put: async (k, value, ttl) => {
      ttls.push(ttl);
      m.set(k, { value, at: "2026-12-03T05:00:00.000Z" });
    },
  };
}

describe("rwa index", () => {
  it("parses the recorded issuer answers", () => {
    expect(parseIssuersList(REC.issuersList).map((i) => i.id)).toContain("xstocks-ecosystem");
    const x = parseIssuer(REC.issuers["xstocks-ecosystem"])!;
    expect(x.name).toBe("xStocks");
    expect(x.tokens.find((t) => t.coinId === "tesla-xstock")?.platforms.solana).toBe(TSLAX);
    expect(parseIssuer(null)).toBeNull();
    expect(parseIssuersList({ not: "a list" })).toEqual([]);
  });

  it("maps Solana addresses to the asset, its kind and the issuer, from recorded issuer answers", () => {
    const idx = buildRwaIndex(recordedIssuers(), recordedList());
    expect(idx.byMint[TSLAX]).toMatchObject({ rwaId: "tesla", name: "Tesla", kind: "stock", issuer: "xStocks", issuerId: "xstocks-ecosystem", coinId: "tesla-xstock", how: "symbol_and_name" });
    expect(idx.byMint[TSLAON]).toMatchObject({ rwaId: "tesla", issuer: "Ondo Finance" });
    expect(idx.byMint[TSLA_BP]).toMatchObject({ rwaId: "tesla", issuer: "Backpack Securities" });
    const amd = Object.values(idx.byMint).find((e) => e.coinId === "amd-xstock")!;
    expect(amd.rwaId).toBe("amd"); // not "Advanced Micro-Fabrication Equipment"
    const googl = Object.values(idx.byMint).find((e) => e.coinId === "alphabet-xstock")!;
    expect(googl.rwaId).toBe("alphabet-class-a");
    const paxg = Object.values(idx.byMint).find((e) => e.coinId === "pax-gold")!;
    expect(paxg).toMatchObject({ rwaId: "gold", kind: "commodity", how: "commodity" });
    // Coinbase's Tesla lives on Base only: not in a Solana index.
    expect(Object.values(idx.byMint).some((e) => e.coinId === "tesla-coinbase-tokenized-stocks")).toBe(false);
    expect(idx.solanaTokens).toBe(7);
    expect(idx.unmatched).toBe(0);
  });

  it("counts tokens it can't match and never matches a commodity by a word inside a longer name", () => {
    const list = parseRwaList([
      { id: "natural-gas-futures", symbol: "ng", name: "Natural Gas", asset_type: "commodity" },
      { id: "gold", symbol: "xau", name: "Gold", asset_type: "commodity" },
    ]);
    const lookup = rwaLookup(list);
    expect(matchRwa({ symbol: "xopx", name: "SPDR S&P Oil & Gas Exploration & Production ETF xStock" }, lookup)).toBeNull();
    expect(matchRwa({ symbol: "vnxau", name: "VNX Gold" }, lookup)?.matches.map((r) => r.id)).toEqual(["gold"]);
    expect(matchRwa({ symbol: "xng", name: "Natural Gas Token" }, lookup)?.matches.map((r) => r.id)).toEqual(["natural-gas-futures"]);
    const idx = buildRwaIndex([{ id: "i", name: "Issuer", tokens: [{ coinId: "mystery", symbol: "zzzq", name: "Mystery Corp xStock", platforms: { solana: "Mys7ery" } }] }], list);
    expect(idx).toMatchObject({ solanaTokens: 1, unmatched: 1, byMint: {} });
  });

  it("keeps the second candidate when two assets fit, so the lookup can confirm either", () => {
    const list = parseRwaList([
      { id: "tencent", symbol: "tcehy", name: "Tencent", asset_type: "stock" },
      { id: "tencent-holdings", symbol: "0700.hk", name: "Tencent Holdings", asset_type: "stock" },
    ]);
    const idx = buildRwaIndex([{ id: "x", name: "xStocks", tokens: [{ coinId: "tencent-xstock", symbol: "tcentx", name: "Tencent xStock", platforms: { solana: "Tcent" } }] }], list);
    expect(idx.byMint.Tcent).toMatchObject({ rwaId: "tencent", alternates: ["tencent-holdings"], how: "name" });
  });

  it("builds from 1 + issuers + 1 calls, cached for 24 hours, and spends nothing on the second build", async () => {
    const cache = memoryCache();
    const a = fakeCg(indexRoutes(), cache);
    const idx = await rwaIndex(a.cg);
    expect(idx.records).toHaveLength(7); // issuers list, 5 issuers, the asset list
    expect(a.log.credits("coingecko")).toBe(7);
    expect(cache.ttls.every((t) => t === 86_400)).toBe(true);
    expect(idx.calls.issuersList).toBe("cg-1");
    expect(idx.calls.issuers["xstocks-ecosystem"]).toMatch(/^cg-\d+$/);
    expect(idx.calls.list).toMatch(/^cg-\d+$/);
    expect(idx.byMint[TSLAX].rwaId).toBe("tesla");
    expect(JSON.stringify(idx.records)).not.toMatch(/test-key|api-key/);

    const b = fakeCg(indexRoutes(), cache);
    const again = await rwaIndex(b.cg);
    expect(again.records.every((r) => r.cached && r.credits === 0)).toBe(true);
    expect(b.seen).toHaveLength(0);
    expect(Object.keys(again.byMint).sort()).toEqual(Object.keys(idx.byMint).sort());
  });

  it("leaves out an issuer that fails and is empty when the asset list fails", async () => {
    const routes = { ...indexRoutes(), "/rwas/issuers/ondo-tokenized-assets": new Response("bad", { status: 400 }) };
    const idx = await rwaIndex(fakeCg(routes).cg);
    expect(idx.failedIssuers).toEqual(["ondo-tokenized-assets"]);
    expect(idx.byMint[TSLAON]).toBeUndefined();
    expect(idx.byMint[TSLAX]).toBeDefined();

    const noList = await rwaIndex(fakeCg({ ...indexRoutes(), "/rwas/list": new Response("bad", { status: 400 }) }).cg);
    expect(noList.byMint).toEqual({});
    expect(noList.records.some((r) => r.status === 400)).toBe(true);
    const noIssuers = await rwaIndex(fakeCg({}).cg);
    expect(noIssuers.byMint).toEqual({});
  });
});

describe("rwaFor", () => {
  const held = (mint: string, price: number | null, amount = 2_000_000n) =>
    snapshot([{ label: `acct-${mint}`, mint, amount, decimals: 6 }], { markets: [market(mint, "TSLAx", price, 250_000)] });
  const prices = (u: URL) =>
    Object.fromEntries(
      (u.searchParams.get("ids") ?? "").split(",").map((id) => [id, { usd: id === "tesla-ondo-tokenized-stock" ? 420.1 : id === "tesla-coinbase-tokenized-stocks" ? 431 : 425, usd_24h_vol: id === "tesla-ondo-tokenized-stock" ? 4_000_000 : 0, last_updated_at: 1_796_270_000 }]),
    );

  it("confirms the token in the asset's own list and prices the other issuers' versions in one call", async () => {
    const { cg, log } = fakeCg({ ...indexRoutes(), "/rwas/tesla": REC.tesla, "/simple/price": prices });
    const s = held(TSLAX, 430);
    const out = await rwaFor([TSLAX, "NotAnRwa111"], s, cg, undefined, () => 1_796_270_100_000);
    const info = out.rwa[TSLAX];
    expect(Object.keys(out.rwa)).toEqual([TSLAX]);
    expect(info).toMatchObject({ rwaId: "tesla", name: "Tesla", kind: "stock", issuer: "xStocks", priceUsd: 430, listing: "us", rwaSymbol: "tsla" });
    expect(info.referenceUsd).toBeCloseTo(424.564, 2);
    // Other issuers only: xStocks' own wrapped token on other chains is left out.
    expect(info.otherIssuers.some((o) => o.issuer === "xStocks")).toBe(false);
    expect(info.otherIssuers.find((o) => o.issuer === "Ondo Finance")).toMatchObject({ network: "solana", mint: TSLAON, priceUsd: 420.1, volume24hUsd: 4_000_000, coinId: "tesla-ondo-tokenized-stock" });
    expect(info.otherIssuers.find((o) => o.issuer === "Coinbase")).toMatchObject({ network: "base", priceUsd: 431, volume24hUsd: 0 });
    const paths = log.records.map((r) => r.path);
    expect(paths.filter((p) => p === "/rwas/{id}")).toHaveLength(1);
    expect(paths.filter((p) => p === "/simple/price")).toHaveLength(1);
    expect(log.records).toHaveLength(9); // 7 index + 1 asset + 1 price
    expect(info.calls?.asset).toBe(log.records.find((r) => r.path === "/rwas/{id}")!.id);
    expect(info.calls?.others).toBe(log.records.find((r) => r.path === "/simple/price")!.id);
    expect(info.calls?.market).toBe("cg-2");
    expect(info.callIds).toEqual(expect.arrayContaining([info.calls!.asset!, info.calls!.others!, "cg-2"]));
  });

  it("drops stale prices of other versions", async () => {
    const { cg } = fakeCg({ ...indexRoutes(), "/rwas/tesla": REC.tesla, "/simple/price": prices });
    const out = await rwaFor([TSLAX], held(TSLAX, 430), cg, undefined, () => (1_796_270_000 + 2 * 86_400) * 1000);
    expect(out.rwa[TSLAX].otherIssuers.every((o) => o.priceUsd === null && o.volume24hUsd === null)).toBe(true);
  });

  it("shows nothing when the asset's own token list doesn't name the address", async () => {
    const other = { ...REC.tesla, tokens: REC.tesla.tokens.filter((t: { id: string }) => t.id !== "tesla-xstock") };
    const { cg, log } = fakeCg({ ...indexRoutes(), "/rwas/tesla": other, "/simple/price": prices });
    const out = await rwaFor([TSLAX], held(TSLAX, 430), cg);
    expect(out.rwa).toEqual({});
    expect(log.records.some((r) => r.path === "/simple/price")).toBe(false);
  });

  it("tries the alternate asset when the first match is not confirmed", async () => {
    const idx = await rwaIndex(fakeCg(indexRoutes()).cg);
    idx.byMint[TSLAX] = { ...idx.byMint[TSLAX], rwaId: "tesla-wrong", alternates: ["tesla"] };
    const { cg, log } = fakeCg({ "/rwas/tesla-wrong": { ...REC.tesla, id: "tesla-wrong", tokens: [] }, "/rwas/tesla": REC.tesla, "/simple/price": prices });
    const out = await rwaFor([TSLAX], held(TSLAX, 430), cg, idx);
    expect(out.rwa[TSLAX].rwaId).toBe("tesla");
    expect(log.records.filter((r) => r.path === "/rwas/{id}")).toHaveLength(2);
  });

  it("soft-fails: a failed asset call shows nothing, a failed price call leaves prices unknown", async () => {
    const a = await rwaFor([TSLAX], held(TSLAX, 430), fakeCg({ ...indexRoutes(), "/rwas/tesla": new Response("x", { status: 400 }) }).cg);
    expect(a.rwa).toEqual({});
    const b = await rwaFor([TSLAX], held(TSLAX, 430), fakeCg({ ...indexRoutes(), "/rwas/tesla": REC.tesla, "/simple/price": new Response("x", { status: 400 }) }).cg);
    expect(b.rwa[TSLAX].otherIssuers.length).toBeGreaterThan(0);
    expect(b.rwa[TSLAX].otherIssuers.every((o) => o.priceUsd === null)).toBe(true);
    expect(b.rwa[TSLAX].calls?.others).toBeNull();
  });

  it("parses the recorded asset answer", () => {
    const a = parseRwaAsset(REC.tesla)!;
    expect(a).toMatchObject({ id: "tesla", symbol: "tsla", kind: "stock" });
    expect(a.tokens.find((t) => t.coinId === "tesla-xstock")?.issuer).toEqual({ id: "xstocks-ecosystem", name: "xStocks" });
    expect(parseRwaAsset({})).toBeNull();
  });
});

describe("premium and discount", () => {
  it("is signed percent against the reference", () => {
    expect(premiumPct(102, 100)).toBeCloseTo(2, 10);
    expect(premiumPct(98, 100)).toBeCloseTo(-2, 10);
    expect(premiumPct(100, 100)).toBe(0);
    expect(premiumPct(430, 424.5641870710754)).toBeCloseTo(1.2803, 3);
  });
  it("is unknown when either side is missing, zero or a different unit", () => {
    expect(premiumPct(null, 100)).toBeNull();
    expect(premiumPct(100, null)).toBeNull();
    expect(premiumPct(undefined, 100)).toBeNull();
    expect(premiumPct(0, 100)).toBeNull();
    expect(premiumPct(100, 0)).toBeNull();
    expect(premiumPct(Number.NaN, 100)).toBeNull();
    expect(premiumPct(140, 4300)).toBeNull(); // a gram of gold against an ounce
    expect(premiumPct(151, 100)).toBeNull();
    expect(premiumPct(149, 100)).toBeCloseTo(49, 10);
  });
});

describe("US market hours (our rule)", () => {
  const at = (iso: string) => usMarketState(new Date(iso));
  it("is open on a weekday in regular hours, in winter and in summer time", () => {
    expect(at("2026-12-02T15:00:00Z")).toMatchObject({ open: true, nyTime: "10:00" }); // Wed 10:00 EST
    expect(at("2026-12-02T14:30:00Z")).toMatchObject({ open: true, nyTime: "09:30" });
    expect(at("2026-07-06T13:45:00Z")).toMatchObject({ open: true, nyTime: "09:45" }); // Mon 09:45 EDT
  });
  it("is closed on a weekday before the open and after the close", () => {
    expect(at("2026-12-02T14:29:00Z")).toMatchObject({ open: false, reason: "before_open" });
    expect(at("2026-12-02T21:00:00Z")).toMatchObject({ open: false, reason: "after_close", nyTime: "16:00" });
    expect(at("2026-12-03T06:00:00Z")).toMatchObject({ open: false, reason: "before_open", nyDate: "2026-12-03", nyTime: "01:00" });
  });
  it("is closed at weekends", () => {
    expect(at("2026-12-05T17:00:00Z")).toMatchObject({ open: false, reason: "weekend" }); // Saturday noon
    expect(at("2026-12-07T03:00:00Z")).toMatchObject({ open: false, reason: "weekend", nyDate: "2026-12-06" }); // Sunday night in New York, Monday in UTC
  });
  it("is closed on 2026 market holidays and after an early close", () => {
    expect(at("2026-11-26T16:00:00Z")).toMatchObject({ open: false, reason: "holiday", detail: "Thanksgiving Day" });
    expect(at("2026-07-03T15:00:00Z")).toMatchObject({ open: false, reason: "holiday" });
    expect(at("2026-11-27T17:30:00Z")).toMatchObject({ open: true }); // 12:30 on the early-close day
    expect(at("2026-11-27T18:30:00Z")).toMatchObject({ open: false, reason: "after_close" }); // 13:30
  });
  it("doesn't claim open outside 2026, where it knows no holidays", () => {
    expect(at("2027-01-05T15:00:00Z")).toBeNull();
    expect(at("2027-01-09T15:00:00Z")).toMatchObject({ open: false, reason: "weekend" });
    expect(usMarketState(new Date("nonsense"))).toBeNull();
  });
});

describe("rwa detector", () => {
  const OPEN = "2026-12-02T15:00:00.000Z"; // Wednesday 10:00 New York
  const CLOSED = "2026-12-05T17:00:00.000Z"; // Saturday
  const info = (over: Partial<RwaDetail> = {}): RwaDetail => ({
    mint: TSLAX,
    rwaId: "tesla",
    name: "Tesla",
    kind: "stock",
    issuer: "xStocks",
    otherIssuers: [
      { issuer: "Ondo Finance", network: "solana", mint: TSLAON, priceUsd: 99.5, volume24hUsd: 4_000_000 },
      { issuer: "Coinbase", network: "base", mint: "0xb2", priceUsd: 101 }, // no volume field: taken as given
      { issuer: "Gram Gold", network: "ethereum", priceUsd: 3 }, // a different unit: never the cheapest
      { issuer: "Unpriced", network: "solana", priceUsd: null },
      { issuer: "Dead Market", network: "arbitrum-one", priceUsd: 90, volume24hUsd: 0 }, // cheaper, but nobody trades it
      { issuer: "Unknown Volume", network: "ethereum", priceUsd: 91, volume24hUsd: null },
    ],
    priceUsd: 100,
    referenceUsd: 100,
    callIds: ["cg-10", "cg-12", "cg-20", "cg-21", "cg-2"],
    issuerId: "xstocks-ecosystem",
    rwaSymbol: "tsla",
    listing: "us",
    referenceAt: "2026-12-02T14:58:00Z",
    calls: { issuer: ["cg-10", "cg-12"], asset: "cg-20", others: "cg-21", market: "cg-2" },
    ...over,
  });
  const snap = (price: number | null, o: { asOf?: string; info?: Partial<RwaDetail>; amount?: bigint; pools?: boolean } = {}): WalletSnapshot => {
    const pool = "TopPoo1";
    const s = snapshot([{ label: "tslax", mint: TSLAX, amount: o.amount ?? 1_000_000n, decimals: 6 }], {
      markets: [{ ...market(TSLAX, "TSLAx", price, 300_000, pool), name: "Tesla xStock" }],
      pools: o.pools === false ? [] : [{ pool, name: "TSLAx / USDC", reserveUsd: 180_000, volume24hUsd: 50_000, change24hPct: 1, createdAt: null, lockedLiquidityPct: null }],
    });
    return { ...s, asOf: o.asOf ?? OPEN, rwa: { [TSLAX]: info({ priceUsd: price, ...o.info }) } };
  };
  const one = (s: WalletSnapshot) => {
    const r = rwa(s, T);
    expect(r.candidates).toHaveLength(1);
    return r.candidates[0];
  };
  const fact = (c: Candidate, re: RegExp) => c.facts.find((f) => re.test(f.label));

  it("makes an information card with every fact tied to its calls", () => {
    const c = one(snap(103, { amount: 10_000_000n }));
    expect(c.id).toBe(`rwa:${TSLAX}`);
    expect(c.kind).toBe("rwa");
    expect(c.action).toEqual({ type: "none" });
    expect(c.subject).toEqual({ mint: TSLAX, symbol: "TSLAx", name: "Tesla xStock" });
    expect(c.facts.map((f) => f.id)).toEqual(c.facts.map((_, i) => `f${i + 1}`));
    expect(fact(c, /worth now/)).toMatchObject({ value: 1030, display: "$1,030.00", callIds: ["hel-1", "hel-2", "cg-2"] });
    expect(fact(c, /who issues/)).toMatchObject({ value: "xStocks", callIds: ["cg-10", "cg-12"] });
    expect(fact(c, /stands for/)).toMatchObject({ display: "Tesla, a stock", callIds: ["cg-10", "cg-12", "cg-20"] });
    expect(fact(c, /^CoinGecko's price for Tesla/)).toMatchObject({ value: 100, callIds: ["cg-20"], asOf: "2026-12-02T14:58:00Z" });
    expect(fact(c, /against CoinGecko's price/)).toMatchObject({ value: 3, unit: "pct", display: "3.0% above", ours: true, callIds: ["cg-2", "cg-20"] });
    expect(fact(c, /cheapest version/)).toMatchObject({ value: "Ondo Finance on Solana", display: "Ondo Finance on Solana at $99.50", callIds: ["cg-20", "cg-21"] });
    expect(fact(c, /that version's price/)?.display).toBe("3.4% cheaper");
    expect(fact(c, /other issuers that CoinGecko lists/)?.value).toBe(6);
    expect(fact(c, /cheapest version/)?.label).toBe("the cheapest version from another issuer that traded at least $10,000 in 24 hours");
    expect(fact(c, /US stock market/)).toMatchObject({ value: "open", display: "open (10:00 New York time)", ours: true, callIds: [] });
    expect(fact(c, /top pool/)).toMatchObject({ value: 180_000, callIds: ["cg-3", "cg-2"] });
    expect(fact(c, /our bar/)).toMatchObject({ value: 5, display: "$5", ours: true });
    expect(c.severity).toBe("medium");
    expect(c.reasonCodes).toEqual(["rwa_held", "rwa_premium_over_2pct"]);
    expect(checkProposal(c, snap(103), T).ok).toBe(true);
  });

  it("never calls another version cheaper when this token trades in a different unit (SanDisk, Dec 3)", () => {
    // Live: SNDKx at $735 while CoinGecko's SanDisk price and the other versions sat near $91.
    const c = one(snap(735, { info: { referenceUsd: 91, otherIssuers: [{ issuer: "Reality", network: "arbitrum-one", priceUsd: 91.11, volume24hUsd: 50_000 }] } }));
    expect(fact(c, /cheapest version/)).toBeUndefined();
    expect(fact(c, /that version's price/)).toBeUndefined();
    expect(fact(c, /against CoinGecko's price/)).toMatchObject({ value: "not comparable", unit: "text", ours: true });
    expect(c.reasonCodes).toContain("rwa_unit_differs");
    expect(c.severity).toBe("low");
  });

  it("is low for a small gap while the market is open, and says discount below", () => {
    const c = one(snap(99.5));
    expect(fact(c, /against CoinGecko's price/)?.display).toBe("0.5% below");
    expect(c.severity).toBe("low");
    expect(one(snap(97.9)).severity).toBe("medium");
    expect(one(snap(97.9)).reasonCodes).toContain("rwa_discount_over_2pct");
    expect(one(snap(102)).severity).toBe("low"); // exactly 2% is not over 2%
  });

  it("is medium when the market is closed and the gap is over 1%", () => {
    const closed = one(snap(101.5, { asOf: CLOSED }));
    expect(fact(closed, /US stock market/)?.display).toBe("closed: weekend (12:00 New York time)");
    expect(closed.severity).toBe("medium");
    expect(closed.reasonCodes).toEqual(["rwa_held", "market_closed", "market_closed_gap_over_1pct"]);
    expect(one(snap(101.5)).severity).toBe("low"); // the same gap while open
    expect(one(snap(100.5, { asOf: CLOSED })).severity).toBe("low"); // closed, small gap
  });

  it("never makes missing data a signal", () => {
    const noRef = one(snap(110, { asOf: CLOSED, info: { referenceUsd: null } }));
    expect(fact(noRef, /against CoinGecko's price/)).toBeUndefined();
    expect(fact(noRef, /^CoinGecko's price for/)).toBeUndefined();
    expect(noRef.severity).toBe("low");
    const otherUnit = one(snap(10, { info: { referenceUsd: 100, otherIssuers: [] } })); // 90% "below": a unit mismatch
    expect(fact(otherUnit, /against CoinGecko's price/)).toMatchObject({ value: "not comparable", unit: "text" }); // said, never a premium
    expect(fact(otherUnit, /cheapest version/)).toBeUndefined();
    expect(otherUnit.severity).toBe("low");
    const noOthers = one(snap(100, { info: { otherIssuers: [{ issuer: "X", priceUsd: null }] } }));
    expect(fact(noOthers, /cheapest version/)).toBeUndefined();
    const nonUs = one(snap(101.5, { asOf: CLOSED, info: { listing: "non_us" } }));
    expect(fact(nonUs, /US stock market/)).toBeUndefined();
    expect(nonUs.severity).toBe("low");
    const unknownListing = one(snap(101.5, { asOf: CLOSED, info: { listing: undefined } }));
    expect(fact(unknownListing, /US stock market/)).toBeUndefined();
    const noPool = one(snap(100, { pools: false }));
    expect(fact(noPool, /top pool/)).toBeUndefined();
    expect(fact(noPool, /across this token's pools/)?.value).toBe(300_000);
    // No price at all: no value, no card.
    expect(rwa(snap(null), T).candidates).toEqual([]);
    expect(rwa({ ...snap(100), rwa: undefined }, T).candidates).toEqual([]);
  });

  it("skips holdings under $5", () => {
    expect(rwa(snap(100, { amount: 49_000n }), T).candidates).toEqual([]); // $4.90
    expect(rwa(snap(100, { amount: 50_000n }), T).candidates).toHaveLength(1); // $5.00
  });

  it("cites RwaInfo.callIds when the detailed call map is missing", () => {
    const c = one(snap(100, { info: { calls: undefined } }));
    expect(fact(c, /who issues/)?.callIds).toEqual(["cg-10", "cg-12", "cg-20", "cg-21", "cg-2"]);
  });

  it("keeps third-party names as plain text", () => {
    const c = one(snap(100, { info: { issuer: "Evil <script>{f1}</script> Co", name: "Tesla\u0000 {f2}" } }));
    expect(String(fact(c, /who issues/)?.value)).not.toMatch(/[<>{}]/);
    expect(String(fact(c, /stands for/)?.value)).not.toMatch(/[{}\u0000]/);
  });
});
