import { describe, expect, it } from "vitest";
import { exit, runDetectors } from "../src/core/detectors";
import { checkProposal, clampExitThresholds, exitSignals, isListedTokenizedAsset, SWAP_SLIPPAGE_BPS, SWAP_SLIPPAGE_THIN_BPS } from "../src/core/policy";
import { USDC_MINT } from "../src/core/jupiter";
import { DEFAULT_THRESHOLDS as T, type Candidate, type RwaInfo, type WalletSnapshot } from "../src/core/types";
import type { TokenInfo, TokenMarket } from "../src/core/cg";
import { addr, info, JUP, market, poolOf, snapshot, WIF, type AccountSpec } from "./support/wallet";

const jupPool = poolOf(JUP); // recorded: about $1.6M
const wifPool = poolOf(WIF);
// 100 JUP ≈ $22, 1,000 WIF ≈ $135
const holdings: AccountSpec[] = [
  { label: "jup", mint: JUP.mint, amount: 100_000_000n },
  { label: "wif", mint: WIF.mint, amount: 1_000_000_000n },
];
const fact = (c: Candidate, label: RegExp) => c.facts.find((f) => label.test(f.label));

describe("exit: which holdings get a card", () => {
  it("fires on two warning signs, sells the whole holding to USDC, and ties every fact to its call", () => {
    const s = snapshot(holdings, {
      markets: [JUP, WIF],
      pools: [jupPool, wifPool],
      info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 }), info(WIF.mint, { top10Pct: 75 })], // WIF: one sign only
    });
    const r = exit(s, T);
    expect(r.candidates).toHaveLength(1);
    const c = r.candidates[0];
    expect(c.id).toBe(`exit:${JUP.mint}`);
    expect(c.kind).toBe("exit");
    expect(c.action).toEqual({ type: "swap_to_usdc", mint: JUP.mint, amountRaw: "100000000", decimals: 6, maxSlippageBps: SWAP_SLIPPAGE_BPS });
    expect(c.reasonCodes.sort()).toEqual(["authority_live", "top10_concentrated"]);
    expect(c.severity).toBe("medium");
    expect(fact(c, /worth now/)).toMatchObject({ value: 100 * JUP.priceUsd!, callIds: ["hel-1", "hel-2", "cg-2"] });
    expect(fact(c, /can still change/)).toMatchObject({ display: "its creator can still mint more", callIds: ["cg-4"] });
    expect(fact(c, /top 10 holders$/)).toMatchObject({ value: 75, display: "75%", callIds: ["cg-4"] });
    expect(fact(c, /our rule: top 10/)).toMatchObject({ ours: true, display: "60%" });
    expect(fact(c, /slip/)).toMatchObject({ ours: true, display: "1%" });
    expect(c.facts.map((f) => f.id)).toEqual(c.facts.map((_, i) => `f${i + 1}`));
  });

  it("reads the pool's 24-hour fall from pools/multi, and allows 3% slippage when the pool is under $50k", () => {
    const thinPool = { ...jupPool, reserveUsd: 30_000, change24hPct: -55 };
    const thinJup = { ...JUP, reserveUsd: 30_000 };
    const s = snapshot(holdings.slice(0, 1), { markets: [thinJup], pools: [thinPool], info: [info(JUP.mint, { gtScore: 12 })] });
    const c = exit(s, T).candidates[0];
    expect(c.reasonCodes.sort()).toEqual(["low_gt_score", "pool_down_24h"]);
    expect(fact(c, /main pool/)).toMatchObject({ value: -55, display: "-55%", callIds: ["cg-3"] });
    if (c.action.type !== "swap_to_usdc") throw new Error();
    expect(c.action.maxSlippageBps).toBe(SWAP_SLIPPAGE_THIN_BPS);
  });

  it("makes three signs, or two on a large position, high severity", () => {
    const s = snapshot(holdings, {
      markets: [JUP, WIF],
      pools: [jupPool, wifPool],
      info: [info(JUP.mint, { freezeAuthority: "yes", top10Pct: 90, gtScore: 5 }), info(WIF.mint, { mintAuthority: "yes", top10Pct: 90 })],
    });
    const bySeverity = Object.fromEntries(exit(s, T).candidates.map((c) => [c.subject.mint, c.severity]));
    expect(bySeverity).toEqual({ [JUP.mint]: "high", [WIF.mint]: "high" }); // JUP: 3 signs; WIF: 2 signs on ≈ $135
    // What is at stake (decide shows a high exit whatever Claude chose only from $100): the holding's value.
    for (const c of exit(s, T).candidates) expect(c.exposureUsd, c.subject.symbol).toBe(c.facts.find((f) => /worth now/.test(f.label))!.value);
  });

  it("stays quiet for one sign, small positions, unpriced tokens and missing data", () => {
    const odd = addr("odd");
    const s = snapshot([...holdings, { label: "odd", mint: odd, amount: 10n ** 12n }], {
      markets: [{ ...JUP, priceUsd: 0.01 }, WIF, market(odd, "ODD", null, 1_000)], // 100 JUP now worth $1
      pools: [jupPool, wifPool],
      info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 99 }), info(WIF.mint, { gtScore: 10 }), info(odd, { mintAuthority: "yes", top10Pct: 99 })],
    });
    expect(exit(s, T)).toEqual({ candidates: [], blocks: [] });
    expect(exit(snapshot(holdings, { markets: [JUP, WIF] }), T).candidates).toEqual([]); // no token info at all
  });

  it("logs a holding that shows the signs but can't be sold", () => {
    const s = snapshot([{ ...holdings[0], state: "frozen" }], { markets: [JUP], pools: [jupPool], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 90 })] });
    const r = exit(s, T);
    expect(r.candidates).toEqual([]);
    expect(r.blocks).toMatchObject([{ kind: "exit", mint: JUP.mint, rule: "unsellable" }]);
    expect(r.blocks[0].detail).toMatch(/frozen/);
  });

  it("never sells USDC", () => {
    const usdc = market(USDC_MINT, "USDC", 1, 1e9);
    const s = snapshot([{ label: "usdc", mint: USDC_MINT, amount: 50_000_000n }], { markets: [usdc], info: [info(USDC_MINT, { mintAuthority: "yes", freezeAuthority: "yes", top10Pct: 90 })] });
    expect(exit(s, T).candidates).toEqual([]);
  });

  it("lets memory make the card rarer, never more eager", () => {
    const clamped = clampExitThresholds({ ...T, exitMinPositionUsd: 1, exitTop10Pct: 10, exitLowGtScore: 90, exitReserveDropPct: 5 });
    expect(clamped).toMatchObject({ exitMinPositionUsd: 5, exitTop10Pct: 60, exitLowGtScore: 30, exitReserveDropPct: 40 });
    const s = snapshot(holdings.slice(0, 1), { markets: [JUP], pools: [jupPool], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] });
    expect(exit(s, { ...T, exitMinPositionUsd: 100 }).candidates).toEqual([]); // raised bar: $22 is too small now
    expect(exitSignals(JUP.mint, s, { ...T, exitTop10Pct: 10 })).toHaveLength(2); // looser value ignored
    expect(exit(s, { ...T, exitMinPositionUsd: Number.NaN }).candidates).toHaveLength(1);
  });

  it("joins the other detectors", () => {
    const s = snapshot(holdings.slice(0, 1), { markets: [JUP], pools: [jupPool], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] });
    expect(runDetectors(s, T).candidates.map((c) => c.kind)).toContain("exit");
  });
});

describe("checkProposal for exit cards", () => {
  const s = snapshot(holdings, { markets: [JUP, WIF], pools: [jupPool, wifPool], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] });
  const c = exit(s, T).candidates[0];
  const swap = c.action.type === "swap_to_usdc" ? c.action : null!;
  const rules = (x: Candidate, snap = s) => checkProposal(x, snap, T).blocks.map((b) => b.rule).sort();

  it("passes what the detector proposed", () => {
    expect(checkProposal(c, s, T)).toEqual({ ok: true, blocks: [] });
  });

  it("refuses a looser slippage, a larger amount, the wrong kind and a bad amount", () => {
    expect(rules({ ...c, action: { ...swap, maxSlippageBps: 500 } })).toEqual(["slippage_over_cap"]);
    expect(rules({ ...c, action: { ...swap, maxSlippageBps: 0 } })).toEqual(["slippage_over_cap"]);
    expect(rules({ ...c, action: { ...swap, amountRaw: "100000001" } })).toEqual(["not_held"]);
    expect(rules({ ...c, kind: "reclaim" })).toEqual(["kind_mismatch"]);
    expect(rules({ ...c, action: { ...swap, amountRaw: "-5" } })).toContain("swap_amount");
  });

  it("refuses when the warning signs or the price are gone, or the position shrank under the bar", () => {
    const calm = snapshot(holdings, { markets: [JUP, WIF], pools: [jupPool, wifPool], info: [info(JUP.mint, { mintAuthority: "yes" })] });
    expect(rules(c, calm)).toEqual(["signals_gone"]);
    const noInfo = snapshot(holdings, { markets: [JUP, WIF], pools: [jupPool, wifPool] });
    expect(rules(c, noInfo)).toEqual(["signals_gone"]); // the tap needs fresh token info too
    const unpriced = snapshot(holdings, { markets: [{ ...JUP, priceUsd: null }, WIF], pools: [jupPool, wifPool], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] });
    expect(rules(c, unpriced)).toEqual(["no_price"]);
    const cheap = snapshot(holdings, { markets: [{ ...JUP, priceUsd: 0.01 }, WIF], pools: [jupPool, wifPool], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] });
    expect(rules(c, cheap)).toEqual(["position_too_small"]);
  });

  it("refuses selling a frozen holding", () => {
    const frozen = snapshot([{ ...holdings[0], state: "frozen" }], { markets: [JUP], pools: [jupPool], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] });
    expect(rules(c, frozen)).toEqual(["unsellable"]);
  });
});

// AAPLx (xStocks' tokenized Apple share) as the aapl-5 wallet held it on Dec 12 (chief-eval): $3,187.68 at $341.22,
// and its GeckoTerminal token info read the same day: mint and freeze authority live, top 10 holders 94.7%, trust
// score 65. Its issuer keeps both authorities by design, so the only real sign is the holder share: no exit card.
describe("exit: a tokenized stock, ETF or commodity CoinGecko lists", () => {
  const AAPLX = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
  const aaplMarket = market(AAPLX, "AAPLx", 341.22, 257_919.65);
  const aaplInfo = info(AAPLX, { mintAuthority: "yes", freezeAuthority: "yes", top10Pct: 94.6636, gtScore: 65.3 });
  const aaplHolding: AccountSpec = { label: "aaplx", mint: AAPLX, amount: 934_200_000n, decimals: 8, program: "token-2022" };
  const listed = (mint: string, kind = "stock"): RwaInfo => ({ mint, rwaId: "apple", name: "Apple", kind, issuer: "xStocks", otherIssuers: [], priceUsd: 341.22, referenceUsd: 340.4, callIds: ["cg-9"] });
  const withRwa = (s: WalletSnapshot, rwa: Record<string, RwaInfo>): WalletSnapshot => ({ ...s, rwa });
  const aapl = (extra: AccountSpec[] = [], infos: TokenInfo[] = [], markets: TokenMarket[] = []) =>
    snapshot([aaplHolding, ...extra], { markets: [aaplMarket, ...markets], info: [aaplInfo, ...infos] });

  it("with no directory lookup in the snapshot, AAPLx still shows two signs: unknown never exempts", () => {
    const s = aapl();
    expect(isListedTokenizedAsset(AAPLX, s)).toBe(false);
    expect(exitSignals(AAPLX, s, T).map((x) => x.code).sort()).toEqual(["authority_live", "top10_concentrated"]);
    expect(exit(s, T).candidates.map((c) => c.id)).toEqual([`exit:${AAPLX}`]);
  });

  it("listed by CoinGecko's tokenized-asset directory: no authority sign, so no exit card for AAPLx", () => {
    const s = withRwa(aapl(), { [AAPLX]: listed(AAPLX) });
    expect(isListedTokenizedAsset(AAPLX, s)).toBe(true);
    expect(exitSignals(AAPLX, s, T).map((x) => x.code)).toEqual(["top10_concentrated"]);
    expect(exit(s, T)).toEqual({ candidates: [], blocks: [] });
    expect(runDetectors(s, T).candidates.filter((c) => c.kind === "exit")).toEqual([]);
  });

  it("covers ETFs and commodities too, and a freeze-only or mint-only authority", () => {
    for (const kind of ["etf", "commodity"]) {
      expect(exitSignals(AAPLX, withRwa(aapl(), { [AAPLX]: listed(AAPLX, kind) }), T).map((x) => x.code), kind).toEqual(["top10_concentrated"]);
    }
    for (const o of [{ mintAuthority: "no" as const }, { freezeAuthority: "no" as const }]) {
      const s = withRwa(snapshot([aaplHolding], { markets: [aaplMarket], info: [{ ...aaplInfo, ...o }] }), { [AAPLX]: listed(AAPLX) });
      expect(exitSignals(AAPLX, s, T).map((x) => x.code)).toEqual(["top10_concentrated"]);
    }
  });

  it("every other sign still counts on a listed tokenized asset", () => {
    const pool = { ...jupPool, pool: addr("aaplx-pool"), reserveUsd: 257_919.65, change24hPct: -55 };
    const s = withRwa(
      snapshot([aaplHolding], { markets: [{ ...aaplMarket, topPool: pool.pool }], pools: [pool], info: [{ ...aaplInfo, gtScore: 12 }] }),
      { [AAPLX]: listed(AAPLX) },
    );
    const c = exit(s, T).candidates;
    expect(c).toHaveLength(1);
    expect(c[0].reasonCodes.sort()).toEqual(["low_gt_score", "pool_down_24h", "top10_concentrated"]);
    expect(c[0].facts.some((f) => /can still change/.test(f.label))).toBe(false);
  });

  it("an ordinary memecoin with live mint authority keeps the sign, and its card, beside a listed stock", () => {
    const meme = addr("meme");
    const memeHolding: AccountSpec = { label: "meme", mint: meme, amount: 10n ** 12n };
    const s = withRwa(
      aapl([memeHolding], [info(meme, { mintAuthority: "yes", top10Pct: 75 })], [market(meme, "MEME", 0.0001, 80_000)]), // $100
      { [AAPLX]: listed(AAPLX) },
    );
    expect(isListedTokenizedAsset(meme, s)).toBe(false);
    const c = exit(s, T).candidates;
    expect(c.map((x) => x.id)).toEqual([`exit:${meme}`]);
    expect(c[0].reasonCodes.sort()).toEqual(["authority_live", "top10_concentrated"]);
    expect(c[0].facts.find((f) => /can still change/.test(f.label))?.display).toBe("its creator can still mint more");
  });

  it("does not exempt another kind, a mismatched entry, or a missing kind", () => {
    const cases: Record<string, RwaInfo>[] = [
      { [AAPLX]: listed(AAPLX, "bond") },
      { [AAPLX]: listed(AAPLX, "") },
      { [AAPLX]: { ...listed(AAPLX), kind: undefined } },
      { [AAPLX]: listed(addr("someone-else")) }, // keyed by AAPLx but naming another address
      { [addr("someone-else")]: listed(addr("someone-else")) },
    ];
    for (const rwa of cases) {
      const s = withRwa(aapl(), rwa);
      expect(isListedTokenizedAsset(AAPLX, s), JSON.stringify(rwa)).toBe(false);
      expect(exit(s, T).candidates).toHaveLength(1);
    }
    // An inherited key is no listing.
    expect(isListedTokenizedAsset("toString", withRwa(aapl(), {}))).toBe(false);
  });

  it("a sale card built before the listing was known is refused once the tap's snapshot knows it", () => {
    const c = exit(aapl(), T).candidates[0];
    expect(checkProposal(c, aapl(), T).ok).toBe(true);
    const r = checkProposal(c, withRwa(aapl(), { [AAPLX]: listed(AAPLX) }), T);
    expect(r.ok).toBe(false);
    expect(r.blocks.map((b) => b.rule)).toEqual(["signals_gone"]);
  });
});
