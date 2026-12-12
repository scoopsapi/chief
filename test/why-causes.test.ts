// The three causes added Dec 12 (P5): a brand-new main pool, heavy trading against the pool, holders piling in. Every
// threshold edge, then a replay of the evaluation's 20 unexplained day movers from the raw records.
import { describe, expect, it } from "vitest";
import replay from "./fixtures/why-replay-dec12.json";
import { HEAVY_TRADING_TIMES, HOLDERS_GROWING_PCT, judge, MOVE_MIN_PCT, SWING_MIN_PCT, YOUNG_POOL_HOURS, YOUNG_POOL_MAX_HOLDERS, type Evidence } from "../src/core/verdict";

const base: Evidence = {
  movePct: 40,
  windowMinutes: 1440,
  moveCallIds: ["cg-1"],
  topSeller: null,
  topBuyer: null,
  bigSellsUsd: null,
  bigBuysUsd: null,
  windowVolumeUsd: null,
  tradeCallIds: [],
  sector: null,
  liquidityRemovedPct: null,
  liquidityCallIds: [],
  news48h: 0,
  newsCallIds: [],
  holdersChange24hPct: null,
  holderCallIds: ["cg-3"],
  poolCallIds: ["cg-2"],
};
const codes = (e: Partial<Evidence>) => judge({ ...base, ...e }).verdicts.map((v) => v.code);
const text = (e: Partial<Evidence>, code: string) => judge({ ...base, ...e }).verdicts.find((v) => v.code === code)?.text;

describe("a brand-new main pool", () => {
  it("fires under 24 hours, not at 24", () => {
    expect(YOUNG_POOL_HOURS).toBe(24);
    expect(codes({ poolAgeHours: 23.9 })).toEqual(["young_pool"]);
    expect(codes({ poolAgeHours: 24 })).toEqual(["no_clear_cause"]);
    expect(codes({ poolAgeHours: 0 })).toEqual(["young_pool"]);
  });
  it("only on a move of 10% or more, either way", () => {
    expect(SWING_MIN_PCT).toBe(10);
    expect(codes({ poolAgeHours: 5, movePct: 9.99 })).toEqual(["no_clear_cause"]);
    expect(codes({ poolAgeHours: 5, movePct: 10 })).toEqual(["young_pool"]);
    expect(codes({ poolAgeHours: 5, movePct: -10 })).toEqual(["young_pool"]);
    expect(codes({ poolAgeHours: 5, movePct: null })).toEqual(["no_clear_cause"]);
  });
  it("not for a widely held token whose busiest pool happens to be new", () => {
    expect(YOUNG_POOL_MAX_HOLDERS).toBe(10_000);
    expect(codes({ poolAgeHours: 5, holderCount: 9_999 })).toEqual(["young_pool"]);
    expect(codes({ poolAgeHours: 5, holderCount: 10_000 })).toEqual(["no_clear_cause"]);
    expect(codes({ poolAgeHours: 5, holderCount: null })).toEqual(["young_pool"]);
  });
  it("unknown or impossible ages say nothing (a look saved before Dec 12 has no age)", () => {
    expect(codes({ poolAgeHours: null })).toEqual(["no_clear_cause"]);
    expect(codes({ poolAgeHours: -1 })).toEqual(["no_clear_cause"]);
    expect(codes({})).toEqual(["no_clear_cause"]);
  });
  it("says its age in plain words", () => {
    expect(text({ poolAgeHours: 0.4 }, "young_pool")).toBe("its market is brand new: its main trading pool opened less than an hour ago, and prices in a market that new swing hard");
    expect(text({ poolAgeHours: 1.2 }, "young_pool")).toBe("its market is brand new: its main trading pool opened about 1 hour ago, and prices in a market that new swing hard");
    expect(text({ poolAgeHours: 14.4 }, "young_pool")).toBe("its market is brand new: its main trading pool opened about 14 hours ago, and prices in a market that new swing hard");
  });
});

describe("heavy trading against the pool", () => {
  it("fires at 10 times the pool, not under", () => {
    expect(HEAVY_TRADING_TIMES).toBe(10);
    expect(codes({ poolUsd: 1000, dayVolumeUsd: 9_999 })).toEqual(["no_clear_cause"]);
    expect(codes({ poolUsd: 1000, dayVolumeUsd: 10_000 })).toEqual(["heavy_trading"]);
  });
  it("only on a move of 10% or more", () => {
    expect(codes({ poolUsd: 1000, dayVolumeUsd: 50_000, movePct: 9.9 })).toEqual(["no_clear_cause"]);
    expect(codes({ poolUsd: 1000, dayVolumeUsd: 50_000, movePct: -10 })).toEqual(["heavy_trading"]);
  });
  it("needs both figures and a pool with money in it", () => {
    expect(codes({ poolUsd: null, dayVolumeUsd: 50_000 })).toEqual(["no_clear_cause"]);
    expect(codes({ poolUsd: 0, dayVolumeUsd: 50_000 })).toEqual(["no_clear_cause"]);
    expect(codes({ poolUsd: 1000, dayVolumeUsd: null })).toEqual(["no_clear_cause"]);
  });
  it("gives both figures, without cents once they are big", () => {
    expect(text({ poolUsd: 357_033.79, dayVolumeUsd: 15_156_948.08, movePct: 323.88 }, "heavy_trading")).toBe(
      "it is trading very heavily: $15,156,948 changed hands in 24 hours, 42 times the $357,034 in its main trading pool (where it's bought and sold)",
    );
    expect(text({ poolUsd: 61.2, dayVolumeUsd: 980.5, movePct: 30 }, "heavy_trading")).toBe("it is trading very heavily: $980.50 changed hands in 24 hours, 16 times the $61.20 in its main trading pool (where it's bought and sold)");
  });
});

describe("holders piling in", () => {
  it("fires at +10% in 24 hours, not under", () => {
    expect(HOLDERS_GROWING_PCT).toBe(10);
    expect(codes({ holdersChange24hPct: 9.9, movePct: 5 })).toEqual(["no_clear_cause"]);
    expect(codes({ holdersChange24hPct: 10, movePct: 5 })).toEqual(["holders_growing"]);
  });
  it("only on a rise of 3% or more: never under a fall, nor a flat day", () => {
    expect(MOVE_MIN_PCT).toBe(3);
    expect(codes({ holdersChange24hPct: 34, movePct: -20 })).toEqual(["no_clear_cause"]);
    expect(codes({ holdersChange24hPct: 34, movePct: 2.9 })).toEqual(["no_clear_cause"]);
    expect(codes({ holdersChange24hPct: 34, movePct: 3 })).toEqual(["holders_growing"]);
  });
  it("words", () => {
    expect(text({ holdersChange24hPct: 34.2 }, "holders_growing")).toBe("new holders are piling in: 34% more wallets hold it than 24 hours ago");
  });
});

describe("order against the other causes", () => {
  it("named actors first, then the new pool, then holders, then heavy trading", () => {
    const seller = { wallet: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", sharePct: 40, callIds: ["cg-2"] };
    expect(codes({ movePct: -40, topSeller: seller, poolAgeHours: 3, poolUsd: 1000, dayVolumeUsd: 20_000 })).toEqual(["one_wallet_sold", "young_pool", "heavy_trading"]);
    expect(codes({ liquidityRemovedPct: 50, liquidityCallIds: ["cg-9"], poolAgeHours: 3, movePct: -40 })).toEqual(["liquidity_pulled", "young_pool"]);
    expect(codes({ poolAgeHours: 3, holdersChange24hPct: 40, poolUsd: 1000, dayVolumeUsd: 20_000 })).toEqual(["young_pool", "holders_growing", "heavy_trading"]);
  });
  it("the new causes never change the severity", () => {
    expect(judge({ ...base, poolAgeHours: 3, poolUsd: 1000, dayVolumeUsd: 20_000, movePct: -15 }).severity).toBe("low");
    expect(judge({ ...base, poolAgeHours: 3, movePct: -25 }).severity).toBe("medium");
  });
  it("every new cause carries the calls behind it", () => {
    for (const v of judge({ ...base, poolAgeHours: 3, holdersChange24hPct: 40, poolUsd: 1000, dayVolumeUsd: 20_000 }).verdicts) expect(v.callIds.length).toBeGreaterThan(0);
  });
});

// The Dec 12 evaluation's raw records (chief-eval/data/results2.jsonl), reduced to the numbers the case file read:
// the main pool's money and day's trading, the 24-hour holder change (unknown on a pool under 6 hours old, as the case
// file treats it), the holder count, the trades' totals and the sector's median. The records say only "under 6 hours"
// for a young pool, so those replay at 5 hours; other ages are not in the records and replay as unknown. Wallet-level
// figures (one wallet's share) are not in the records either: they did not fire at the time.
type Rec = (typeof replay)[number];
const evidenceOf = (r: Rec): Evidence => ({
  ...base,
  movePct: r.movePct,
  poolUsd: r.poolUsd,
  dayVolumeUsd: r.dayVolumeUsd,
  windowVolumeUsd: r.dayVolumeUsd,
  liquidityRemovedPct: r.liquidityRemovedPct,
  holdersChange24hPct: r.holdersChange24hPct,
  holderCount: r.holderCount,
  poolAgeHours: r.poolUnder6h ? 5 : null,
  tradesInWindow: r.tradesInWindow,
  bigSellsUsd: r.bigSellsUsd,
  bigBuysUsd: r.bigBuysUsd,
  sector: r.sectorPct === null ? null : { name: "S", changePct: r.sectorPct, tokens: 10, callIds: ["cg-5"] },
  news48h: r.news48h,
});
const NEW = new Set(["young_pool", "heavy_trading", "holders_growing"]);
const lead = (r: Rec) => judge(evidenceOf(r)).verdicts.find((v) => v.cause);

describe("replay: the evaluation's 20 day movers with no clear cause (Dec 12, raw records)", () => {
  const unexplained = replay.filter((r) => r.mover && r.oldAnswer === "no_clear_cause");
  it("there are 20, as the report says", () => expect(unexplained).toHaveLength(20));

  const named: Record<string, string[]> = {
    // symbol: the causes the case file had in hand
    BEAT: ["young_pool", "heavy_trading"],
    Punch: ["holders_growing", "heavy_trading"],
    doge64: ["young_pool", "heavy_trading"],
    Milwaukee: ["heavy_trading"],
    David: ["heavy_trading"],
    ignite: ["young_pool", "heavy_trading"],
    SCAT: ["young_pool", "heavy_trading"],
    ASTRA: ["young_pool", "heavy_trading"],
    BROK: ["young_pool"], // 9.2 times its pool: under the heavy-trading line
  };
  it("the 11 the report names now get a true cause, from the figures in their own case files", () => {
    const got = unexplained.filter((r) => r.symbol in named);
    expect(got).toHaveLength(11); // Punch is on three wallets
    for (const r of got) {
      const v = judge(evidenceOf(r)).verdicts.filter((x) => x.cause).map((x) => x.code);
      expect([r.symbol, v]).toEqual([r.symbol, named[r.symbol]]);
    }
  });
  it("each cause's figures are the record's own", () => {
    const punch = unexplained.find((r) => r.symbol === "Punch")!;
    expect(judge(evidenceOf(punch)).verdicts.filter((x) => x.cause).map((x) => x.text)).toEqual([
      "new holders are piling in: 34% more wallets hold it than 24 hours ago",
      "it is trading very heavily: $15,156,948 changed hands in 24 hours, 42 times the $357,034 in its main trading pool (where it's bought and sold)",
    ]);
    const beat = unexplained.find((r) => r.symbol === "BEAT")!;
    expect(lead(beat)!.text).toBe("its market is brand new: its main trading pool opened about 5 hours ago, and prices in a market that new swing hard");
  });
  it("the 9 with nothing behind them still get no cause", () => {
    const rest = unexplained.filter((r) => !(r.symbol in named));
    expect(rest.map((r) => r.symbol).sort()).toEqual(["114514", "Bonk", "Jesus", "LEAN", "PCAT", "QQQx", "WEN", "hello", "swordcat"].sort());
    for (const r of rest) expect([r.symbol, lead(r)?.code ?? null]).toEqual([r.symbol, null]);
  });
  it("no new cause fires anywhere else in the 133 records except where the old answer found nothing or the token is new", () => {
    // The rules are new causes only: on every other record they may add a line, but never one that contradicts the
    // record (a fall with holders piling in, a small day put down to a frenzy).
    for (const r of replay) {
      for (const v of judge(evidenceOf(r)).verdicts.filter((x) => NEW.has(x.code))) {
        if (v.code === "holders_growing") expect(r.movePct).toBeGreaterThanOrEqual(MOVE_MIN_PCT);
        else expect(Math.abs(r.movePct)).toBeGreaterThanOrEqual(SWING_MIN_PCT);
      }
    }
    // USDT's busiest pool was under 6 hours old on Dec 12: a widely held token is never "brand new".
    for (const r of replay.filter((x) => x.symbol === "USDT")) expect(codes({ ...evidenceOf(r), movePct: -12 })).not.toContain("young_pool");
  });
});
