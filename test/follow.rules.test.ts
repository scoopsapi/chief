// The desk's pure rules: sizing, settings, token rules, the price rule, the sell ladder, strange sells, crumbs, backstops.
import { describe, expect, it } from "vitest";
import { FOLLOW_DEFAULTS } from "../src/core/follow/contract";
import {
  BACKSTOP,
  clampSettings,
  firstSellTry,
  isCrumbs,
  judgeToken,
  mintFacts,
  nextSellTry,
  pastTimeLimit,
  PRIORITY_LADDER,
  priceCheck,
  SELL_CEILING_BPS,
  SETTINGS_LIMITS,
  sizeBuy,
  strangeSell,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  underStop,
} from "../src/core/follow/rules";
import { USDC_MINT } from "../src/core/jupiter";
import { GOOD_MARKET, mintData } from "./e2e/support/follow";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const room = { openCents: 0, dayCents: 0, heldCents: 0 };

describe("sizing (the follow build's sizeBuy, in dollars)", () => {
  it("buys the fixed amount per trade", () => {
    expect(sizeBuy(FOLLOW_DEFAULTS, 100, room)).toMatchObject({ skip: false, cents: 500, usdcRaw: 5_000_000n, cutBy: null });
  });
  it("buys a share of what Breakout paid, capped by the most per trade", () => {
    expect(sizeBuy({ ...FOLLOW_DEFAULTS, sharePct: 3 }, 100, room)).toMatchObject({ skip: false, cents: 300 });
    expect(sizeBuy({ ...FOLLOW_DEFAULTS, sharePct: 10 }, 100, room)).toMatchObject({ skip: false, cents: 500, cutBy: "your most per trade" });
  });
  it("cuts to the room under the most held and the day's limit, and the account's caps", () => {
    expect(sizeBuy(FOLLOW_DEFAULTS, 100, { ...room, openCents: 1_200 })).toMatchObject({ cents: 300, cutBy: "your most held at once" });
    expect(sizeBuy(FOLLOW_DEFAULTS, 100, { ...room, dayCents: 1_300 })).toMatchObject({ cents: 200, cutBy: "your most per day" });
    expect(sizeBuy(FOLLOW_DEFAULTS, 100, room, { perSwapMaxUsd: 4, usdcDailyCapUsd: null })).toMatchObject({ cents: 400, cutBy: "the account's per-swap limit on chain" });
    expect(sizeBuy(FOLLOW_DEFAULTS, 100, { ...room, dayCents: 900 }, { perSwapMaxUsd: null, usdcDailyCapUsd: 12 })).toMatchObject({ cents: 300, cutBy: "the account's daily limit on chain" });
  });
  it("skips below the minimum, never rounding up", () => {
    const r = sizeBuy(FOLLOW_DEFAULTS, 100, { ...room, openCents: 1_450 });
    expect(r.skip).toBe(true);
    expect(r.cents).toBe(50);
    expect((r as { reason: string }).reason).toMatch(/too small: your most held at once leaves \$0\.50, under your minimum \$1\.00/);
  });
  it("a limit with no room left says which one, plainly, and that nothing more is bought until it frees up; never \"too small\"", () => {
    const reason = (r: ReturnType<typeof sizeBuy>) => (r as { reason: string }).reason;
    // FOLLOW_DEFAULTS: $5 a trade, $15 held at once, $15 a day, $1 minimum.
    const held = sizeBuy(FOLLOW_DEFAULTS, 100, { ...room, openCents: 1_500 });
    expect(held).toMatchObject({ skip: true, cents: 0 });
    expect(reason(held)).toBe("your most held at once ($15.00) is used up: nothing more is bought until some of what the account holds is sold");
    const perTrade = sizeBuy(FOLLOW_DEFAULTS, 150, { ...room, heldCents: 500 });
    expect(reason(perTrade)).toBe("your most per trade ($5.00) is already in this trade: nothing more is bought for it");
    const perTradeShare = sizeBuy({ ...FOLLOW_DEFAULTS, sharePct: 10 }, 100, { ...room, heldCents: 500 });
    expect(reason(perTradeShare)).toBe("your most per trade ($5.00) is already in this trade: nothing more is bought for it");
    // The day's own count: it frees up when enough of the day's buys are 24 hours old to leave room for the minimum.
    const dayBuys = [
      { atMs: NOW - 20 * 3600_000, cents: 500 }, // leaves the window at 16:00 UTC: $5 of room, enough
      { atMs: NOW - 2 * 3600_000, cents: 1_000 },
    ];
    const day = sizeBuy(FOLLOW_DEFAULTS, 100, { ...room, dayCents: 1_500, dayBuys, now: NOW });
    expect(reason(day)).toBe("your most per day ($15.00) is used up: nothing more is bought until it frees up, after 16:00 UTC");
    // Without the day's buys (or the clock), no time is made up.
    expect(reason(sizeBuy(FOLLOW_DEFAULTS, 100, { ...room, dayCents: 1_500 }))).toBe("your most per day ($15.00) is used up: nothing more is bought until it frees up");
    // The on-chain daily limit: plain, and never a reset time (the desk doesn't read the chain's own window).
    const onChain = sizeBuy({ ...FOLLOW_DEFAULTS, perDayUsd: 100, maxOpenUsd: 100 }, 100, { ...room, dayCents: 1_200, dayBuys, now: NOW }, { perSwapMaxUsd: null, usdcDailyCapUsd: 12 });
    expect(reason(onChain)).toBe("the account's daily limit on chain ($12.00) is used up by its buys in the last 24 hours: nothing more is bought until it frees up");
    expect(reason(onChain)).not.toMatch(/UTC|after/);
    const perSwap = sizeBuy(FOLLOW_DEFAULTS, 100, room, { perSwapMaxUsd: 0, usdcDailyCapUsd: null });
    expect(reason(perSwap)).toBe("the account's per-swap limit on chain is $0.00: nothing can be bought");
    // Both account kinds size the same way: a plan's rule buy (no share, the rule's own amount) says the same.
    const rule = sizeBuy({ ...FOLLOW_DEFAULTS, perTradeUsd: 5, sharePct: null }, null, { ...room, dayCents: 1_500, dayBuys, now: NOW });
    expect(reason(rule)).toBe("your most per day ($15.00) is used up: nothing more is bought until it frees up, after 16:00 UTC");
    for (const r of [held, perTrade, perTradeShare, day, onChain, perSwap, rule]) expect(reason(r)).not.toMatch(/too small|under your minimum/);
  });
  it("adds to a trade only up to the share of Breakout's new total, less what is held", () => {
    expect(sizeBuy({ ...FOLLOW_DEFAULTS, sharePct: 4, perTradeUsd: 20, maxOpenUsd: 100, perDayUsd: 100 }, 150, { ...room, heldCents: 400 })).toMatchObject({ skip: false, cents: 200 });
    // Fixed per trade: one buy per trade (what is held already fills it).
    expect(sizeBuy(FOLLOW_DEFAULTS, 150, { ...room, heldCents: 500 }).skip).toBe(true);
  });
  it("with a share and no paid amount, skips", () => {
    expect(sizeBuy({ ...FOLLOW_DEFAULTS, sharePct: 5 }, null, room).skip).toBe(true);
  });
});

describe("the owner's settings, clamped", () => {
  it("keeps every number finite and inside the limits and the account's caps", () => {
    const s = clampSettings({ perTradeUsd: 1e9, sharePct: 400, minUsd: -3, maxOpenUsd: Infinity, perDayUsd: "x", paused: "yes" });
    // The most held and the day's limit are never under the most per trade.
    expect(s).toEqual({ perTradeUsd: SETTINGS_LIMITS.maxPerTradeUsd, sharePct: 100, minUsd: 1, maxOpenUsd: SETTINGS_LIMITS.maxPerTradeUsd, perDayUsd: SETTINGS_LIMITS.maxPerTradeUsd, paused: false });
    expect(clampSettings({ perTradeUsd: 5, maxOpenUsd: 1e9, perDayUsd: -1 })).toMatchObject({ maxOpenUsd: SETTINGS_LIMITS.maxOpenUsd, perDayUsd: 5 });
    expect(clampSettings({ perTradeUsd: 50, perDayUsd: 500 }, { perSwapMaxUsd: 20, usdcDailyCapUsd: 40 })).toMatchObject({ perTradeUsd: 20, perDayUsd: 40 });
    expect(clampSettings({ sharePct: 0 }).sharePct).toBeNull();
    expect(clampSettings({ paused: true }).paused).toBe(true);
    expect(clampSettings({ minUsd: 50, perTradeUsd: 10 }).minUsd).toBe(10);
  });
});

describe("token rules (judgeToken and mintFacts, from Solana and CoinGecko)", () => {
  const mint = "BRKxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx1";
  it("passes a clean, deep token", () => {
    expect(judgeToken(mint, mintFacts(TOKEN_PROGRAM, mintData()), GOOD_MARKET, NOW)).toEqual({ ok: true, cls: "deep", refusals: [] });
  });
  it("refuses a mint or freeze authority, unless on the short named list", () => {
    const r = judgeToken(mint, mintFacts(TOKEN_PROGRAM, mintData({ mintAuthority: true, freezeAuthority: true })), GOOD_MARKET, NOW);
    expect(r.ok).toBe(false);
    expect(r.refusals).toEqual(["not clean: someone can still mint more", "not clean: someone can still freeze it"]);
    expect(judgeToken(USDC_MINT, mintFacts(TOKEN_PROGRAM, mintData({ freezeAuthority: true })), null, NOW)).toMatchObject({ ok: true, cls: "sealed" });
  });
  it("refuses harmful or unknown Token-2022 features", () => {
    const d = new Uint8Array(200);
    d.set(mintData(), 0);
    d[165] = 1;
    const v = new DataView(d.buffer);
    v.setUint16(166, 12, true); // permanent delegate
    v.setUint16(168, 2, true);
    v.setUint16(172, 99, true); // unknown
    v.setUint16(174, 0, true);
    const facts = mintFacts(TOKEN_2022_PROGRAM, d)!;
    expect(facts.extensions).toEqual([12, 99]);
    expect(judgeToken(mint, facts, GOOD_MARKET, NOW).refusals).toEqual(["not clean: Token-2022 permanent delegate (the issuer can take tokens)", "missing fact: unknown Token-2022 feature 99"]);
  });
  it("holds a thin token to every threshold, and refuses missing facts", () => {
    const thin = { liquidityUsd: 30_000, poolCreatedAt: new Date(NOW - 5 * 3600_000).toISOString(), holders: 400, top10Pct: 60, categories: [] };
    const r = judgeToken(mint, mintFacts(TOKEN_PROGRAM, mintData()), thin, NOW);
    expect(r.cls).toBe("thin");
    expect(r.refusals).toEqual(["thin: liquidity about $30K, under the $50K floor", "thin: 5 hours old, under 24", "thin: 400 holders, under 1,000", "thin: top ten holders 60%, over 35%"]);
    const ok = { liquidityUsd: 80_000, poolCreatedAt: new Date(NOW - 48 * 3600_000).toISOString(), holders: 2_000, top10Pct: 30, categories: [] };
    expect(judgeToken(mint, mintFacts(TOKEN_PROGRAM, mintData()), ok, NOW)).toEqual({ ok: true, cls: "thin", refusals: [] });
    expect(judgeToken(mint, null, null, NOW).refusals).toEqual(["missing fact: the mint could not be read on Solana", "missing fact: CoinGecko has no details for this token"]);
    expect(judgeToken(mint, mintFacts(TOKEN_PROGRAM, mintData()), { ...GOOD_MARKET, categories: ["tokenized-stock"] }, NOW).refusals[0]).toMatch(/tokenized stock/);
  });
  it("reads nothing from an account that is not a mint", () => {
    expect(mintFacts("11111111111111111111111111111111", mintData())).toBeNull();
    expect(mintFacts(TOKEN_PROGRAM, new Uint8Array(40))).toBeNull();
  });
});

describe("the price rule", () => {
  it("allows up to 1.5% above Breakout's fill (3% thin), and never at or under the stop", () => {
    // $5 for 9.9 tokens is $0.50505: 1.01% above a $0.50 fill.
    expect(priceCheck({ usdcRaw: 5_000_000n, outRaw: 9_900_000n, decimals: 6, traderPrice: 0.5, stop: 0.45, cls: "deep" }).ok).toBe(true);
    const far = priceCheck({ usdcRaw: 5_000_000n, outRaw: 9_700_000n, decimals: 6, traderPrice: 0.5, stop: 0.45, cls: "deep" });
    expect(far.ok).toBe(false);
    expect(far.fails[0]).toMatch(/3\.09% above Breakout's fill \(limit 1\.5%\)/);
    expect(priceCheck({ usdcRaw: 5_000_000n, outRaw: 9_750_000n, decimals: 6, traderPrice: 0.5, stop: 0.45, cls: "thin" }).ok).toBe(true); // 2.56%
    expect(priceCheck({ usdcRaw: 5_000_000n, outRaw: 12_000_000n, decimals: 6, traderPrice: 0.5, stop: 0.45, cls: "deep" }).fails[0]).toMatch(/at or under Breakout's stop/);
    expect(priceCheck({ usdcRaw: 5_000_000n, outRaw: 10_000_000n, decimals: 6, traderPrice: null, stop: null, cls: "deep" }).ok).toBe(false);
  });
});

describe("the sell ladder", () => {
  it("starts at 3% (thin 5%) and raises the network fee first", () => {
    expect(firstSellTry("deep")).toEqual({ step: 0, priorityLamports: 0, slippageBps: 300, quotedOut: null });
    expect(firstSellTry("thin").slippageBps).toBe(500);
    let l = firstSellTry("deep");
    l = nextSellTry(l, 1_000n);
    expect(l).toMatchObject({ step: 1, priorityLamports: PRIORITY_LADDER[1], slippageBps: 300 });
    l = nextSellTry(l, 995n); // moved 0.5%: slippage stays
    expect(l).toMatchObject({ step: 2, priorityLamports: 1_000_000, slippageBps: 300 });
    l = nextSellTry(l, 900n); // moved 9.5% against us: widened to the ceiling
    expect(l).toMatchObject({ step: 3, priorityLamports: 3_000_000, slippageBps: SELL_CEILING_BPS });
    expect(nextSellTry(l, 900n)).toMatchObject({ step: 3, priorityLamports: 3_000_000 });
  });
});

describe("strange sells and crumbs", () => {
  it("is strange only when more than 30% under both our buy price and the stop", () => {
    const base = { amountRaw: 10_000_000n, costUsd: 5, heldRaw: 10_000_000n, decimals: 6 };
    expect(strangeSell({ ...base, quotedOutRaw: 3_000_000n, stopUsd: 0.45 }).strange).toBe(true); // $0.30 vs 0.50 and 0.45
    expect(strangeSell({ ...base, quotedOutRaw: 4_000_000n, stopUsd: 0.45 }).strange).toBe(false); // 20% under ours
    expect(strangeSell({ ...base, quotedOutRaw: 3_000_000n, stopUsd: 0.4 }).strange).toBe(false); // 25% under the stop
    expect(strangeSell({ ...base, quotedOutRaw: 3_000_000n, stopUsd: null }).strange).toBe(true);
  });
  it("calls under 0.5% of a position crumbs", () => {
    expect(isCrumbs(4n, 1_000n)).toBe(true);
    expect(isCrumbs(5n, 1_000n)).toBe(false);
    expect(isCrumbs(0n, 1_000n)).toBe(true);
  });
});

describe("backstops", () => {
  const plan = { stopUsd: 0.5, targetUsd: 0.7, exitBy: "2026-12-04T10:00:00.000Z", trailBps: null };
  it("counts a check only at least 2% under the stop", () => {
    expect(underStop(0.49, plan)).toBe(true);
    expect(underStop(0.491, plan)).toBe(false);
    expect(underStop(0.1, { ...plan, stopUsd: null })).toBe(false);
    expect(BACKSTOP.stopChecks).toBe(3);
  });
  it("fires 60 minutes past the time limit", () => {
    expect(pastTimeLimit(Date.parse("2026-12-04T11:00:00.000Z"), plan)).toBe(false);
    expect(pastTimeLimit(Date.parse("2026-12-04T11:00:01.000Z"), plan)).toBe(true);
    expect(pastTimeLimit(NOW, { ...plan, exitBy: null })).toBe(false);
  });
});
