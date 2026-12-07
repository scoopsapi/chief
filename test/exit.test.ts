import { describe, expect, it } from "vitest";
import { exit, runDetectors } from "../src/core/detectors";
import { checkProposal, clampExitThresholds, exitSignals, SWAP_SLIPPAGE_BPS, SWAP_SLIPPAGE_THIN_BPS } from "../src/core/policy";
import { USDC_MINT } from "../src/core/jupiter";
import { DEFAULT_THRESHOLDS as T, type Candidate } from "../src/core/types";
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
