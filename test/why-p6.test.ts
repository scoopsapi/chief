// P6 (Dec 12): one rule for every surface. whyHasCause, the headline rule in the case file, old saved whys, and what a
// new why adds (fields only, so the version live before this one still reads it).
import { describe, expect, it } from "vitest";
import { judge, type Evidence } from "../src/core/verdict";
import { answerAt, WHY_CAUSE_ANSWERS, WHY_COMPARISON_ANSWERS, whyHasCause, whyHoldsNow, whyIsCurrent, WHY_QUIET, WHY_QUIET_UNREAD, WHY_QUIET_WITH_NEWS, WHY_VERSION } from "../src/core/whyFresh";
import type { HoldingWhy } from "../src/core/types";

const ev: Evidence = {
  movePct: -8,
  windowMinutes: 1440,
  moveCallIds: [],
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
  holderCallIds: [],
};
const why = (answer: string | null, verdict = "x", v = WHY_VERSION): HoldingWhy => ({
  v,
  mint: "M",
  at: "2026-12-12T08:00:00.000Z",
  windowMinutes: 1440,
  changePct: -8,
  verdict,
  also: [],
  checked: [],
  callIds: [],
  ...(answer ? { basis: { evidence: ev, sol: -1, isSol: false, answer } } : {}),
});

describe("whyHasCause: a why counts as found only when it names a cause or a comparison", () => {
  it("every cause the case file can lead with, and every comparison", () => {
    const causes = ["liquidity_pulled", "thin_trading", "one_wallet_sold", "one_wallet_bought", "sector_move", "big_sells_dominate", "big_buys_dominate", "holders_falling", "young_pool", "holders_growing", "heavy_trading"];
    expect([...WHY_CAUSE_ANSWERS].sort()).toEqual([...causes].sort());
    for (const a of causes) expect(whyHasCause(why(a)), a).toBe(true);
    for (const a of ["same", "apart", "beyond", "unmoved"]) expect(whyHasCause(why(a)), a).toBe(true);
    expect([...WHY_COMPARISON_ANSWERS].sort()).toEqual(["apart", "beyond", "same", "unmoved"]);
  });
  it("matches judge: every code it marks a cause is in the set, and nothing else is", () => {
    // Drive judge through each cause and context line and compare its own `cause` flag with the set.
    const cases: Partial<Evidence>[] = [
      { liquidityRemovedPct: 50 },
      { poolUsd: 100_000, dayVolumeUsd: 1000, tradesInWindow: 3, movePct: -8 },
      { topSeller: { wallet: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", sharePct: 40, callIds: [] } },
      { topBuyer: { wallet: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", sharePct: 40, callIds: [] }, movePct: 8 },
      { sector: { name: "A", changePct: -8, tokens: 9, callIds: [] } },
      { sector: { name: "A", changePct: -30, tokens: 9, callIds: [] } },
      { sector: { name: "A", changePct: 5, tokens: 9, callIds: [] } },
      { bigSellsUsd: 2000, bigBuysUsd: 0, windowVolumeUsd: 4000 },
      { bigSellsUsd: 0, bigBuysUsd: 2000, windowVolumeUsd: 4000, movePct: 8 },
      { holdersChange24hPct: -9 },
      { holdersChange24hPct: 20, movePct: 8 },
      { poolAgeHours: 3, movePct: -30 },
      { poolUsd: 1000, dayVolumeUsd: 20_000, movePct: -30 },
      { news48h: 2, newsTop: { title: "t", source: "s" } },
    ];
    for (const c of cases)
      for (const v of judge({ ...ev, ...c }).verdicts) expect([v.code, WHY_CAUSE_ANSWERS.has(v.code)]).toEqual([v.code, v.cause]);
  });
  it("quiet and market answers name nothing", () => {
    for (const a of ["small", "no_clear_cause", "in_the_news", "market", "sol_market"]) expect(whyHasCause(why(a)), a).toBe(false);
  });
  it("a why saved with no basis (no 24-hour move at the look) is judged by its sentence", () => {
    expect(whyHasCause(why(null, "Liquidity was pulled: about 60% of its main pool removed in 24 hours"))).toBe(true);
    for (const t of [WHY_QUIET, WHY_QUIET_WITH_NEWS, WHY_QUIET_UNREAD, "No clear cause found", "No clear cause found in what CoinGecko shows.", 'Nothing in its trades, holders or sector explains it, but it is in the news: "x" (y)', "A small move for one day: nothing in its trades, holders, news or sector stands out.", "It moved with the wider market; nothing in its own trades stands out.", "It moved with the market: SOL itself moved −5.0% over the day, and nothing token-specific stands out."])
      expect(whyHasCause(why(null, t)), t).toBe(false);
  });
  it("nothing to judge: no", () => {
    expect(whyHasCause(undefined)).toBe(false);
    expect(whyHasCause(null)).toBe(false);
  });
});

describe("the case file never leads with a headline under a move below 3%", () => {
  const news = { news48h: 1, newsCallIds: ["cg-6"], newsTop: { title: "Hylo suffers an attack", source: "X" } };
  it("SOL +1.8% with an unrelated hack headline: no clear cause, the count as context, no headline", () => {
    const v = judge({ ...ev, ...news, movePct: 1.8 }).verdicts;
    expect(v.map((x) => x.code)).toEqual(["no_clear_cause", "news_recent"]);
    expect(JSON.stringify(v)).not.toContain("Hylo");
  });
  it("from 3% either way it may (as news, not a cause)", () => {
    for (const m of [-3, 3, 12]) {
      const v = judge({ ...ev, ...news, movePct: m }).verdicts;
      expect(v[0]).toMatchObject({ code: "in_the_news", cause: false });
    }
    for (const m of [-2.99, 0, 2.99, null]) expect(judge({ ...ev, ...news, movePct: m }).verdicts[0].code).toBe("no_clear_cause");
  });
});

describe("old saved whys still load", () => {
  // A v11 why as the live version saved it on Dec 12 (no pool age, no holder count in its evidence).
  const v11: HoldingWhy = {
    v: 11,
    mint: "M",
    symbol: "SOL",
    at: "2026-12-12T08:12:48.879Z",
    windowMinutes: 1440,
    changePct: 2.16,
    verdict: 'Nothing in its trades, holders or sector explains it, but it is in the news: "Hylo suffers an attack" (X)',
    also: [],
    checked: [{ title: "Recent trades", finding: "…", status: "ok" }],
    callIds: ["cg-1"],
    basis: { evidence: { ...ev, movePct: 2.16, news48h: 1, newsTop: { title: "", source: "" } }, sol: 2.16, isSol: true, answer: "in_the_news" },
  };
  it("is never shown as current (its words follow older rules), and nothing throws on it", () => {
    expect(whyIsCurrent(v11)).toBe(false);
    expect(whyHasCause(v11)).toBe(false);
    expect(() => whyHoldsNow(v11, 2.16, Date.parse("2026-12-12T09:00:00Z"))).not.toThrow();
    expect(() => answerAt(2.16, v11.basis!)).not.toThrow();
  });
  it("its evidence, with no pool age or holder count, gives none of the new causes", () => {
    expect(answerAt(-40, { ...v11.basis!, isSol: false, evidence: { ...v11.basis!.evidence, poolUsd: 1000, dayVolumeUsd: 500 } })).not.toMatch(/young_pool|holders_growing/);
  });
});

describe("a new why adds fields only (the version live before it still reads it)", () => {
  // Evidence's keys as of WHY_VERSION 11 (Dec 12, main 0b519b1): every one keeps its meaning.
  const V11_EVIDENCE = ["movePct", "windowMinutes", "moveCallIds", "topSeller", "topBuyer", "bigSellsUsd", "bigBuysUsd", "biggestSellUsd", "biggestBuyUsd", "windowVolumeUsd", "poolUsd", "dayVolumeUsd", "tradesInWindow", "poolCallIds", "unread", "tradeCallIds", "sector", "liquidityRemovedPct", "liquidityCallIds", "news48h", "newsCallIds", "newsTop", "holdersChange24hPct", "holderCallIds"];
  const ADDED = ["poolAgeHours", "holderCount"];
  it("the version moves once, from 11 to 12", () => expect(WHY_VERSION).toBe(12));
  it("evidence: the old keys plus two optional numbers", () => {
    const full: Required<Evidence> = { ...ev, biggestSellUsd: 1, biggestBuyUsd: 1, poolUsd: 1, dayVolumeUsd: 1, tradesInWindow: 1, poolCallIds: [], unread: [], newsTop: null, poolAgeHours: 1, holderCount: 1 };
    expect(Object.keys(full).sort()).toEqual([...V11_EVIDENCE, ...ADDED].sort());
  });
});
