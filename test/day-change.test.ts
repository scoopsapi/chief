// The wallet's "today" line: its dollar figure is the sum of each counted holding's own 24-hour change in dollars, so a
// holding without a 24-hour change adds nothing to it (Dec 15 outside review: JUP worth $110 after a +10% day and WIF
// worth $990 with no 24-hour change read "+$100.00 (+10%) today", from JUP's +10% applied to the whole $1,100). The
// percent beside it is that dollar figure against the whole counted wallet, the holdings without a change taken as
// unchanged, and a short line says how many were left out. A wallet whose counted holdings all have a change reads as
// before; a look saved before the dollar figure was stored reads as before too.
import { describe, expect, it } from "vitest";
import { buildPortfolio } from "../src/core/portfolio";
import type { Portfolio, WalletSnapshot } from "../src/core/types";
import { pct, signedMoney } from "../src/web/ui/format";
import { leftOutLine, splitHoldings } from "../src/web/ui/spam";
import { addr, JUP, WIF, snapshot } from "./support/wallet";

/** The hero's line as WalletView and the home phone render it (kit.tsx Change, with the suffix "today"). */
const todayLine = (p: Portfolio) => {
  const s = splitHoldings(p);
  return s.changePct === null ? "No change to show today" : `${signedMoney(s.todayUsd)} (${pct(s.changePct)}) today`;
};

/** No SOL; 1,000 JUP at $0.11 ($110, `jupPct` over the day) and 990 WIF at $1 ($990, `wifPct`, or none). */
function reviewerWallet(jupPct: number, wifPct: number | null): WalletSnapshot {
  const s = snapshot(
    [
      { label: "jup", mint: JUP.mint, amount: 1_000_000_000n, decimals: 6 },
      { label: "wif", mint: WIF.mint, amount: 990_000_000n, decimals: 6 },
    ],
    { markets: [{ ...JUP, priceUsd: 0.11 }, { ...WIF, priceUsd: 1 }], solUsd: 140 },
  );
  s.solLamports = 0;
  s.prices = { [JUP.mint]: { priceUsd: 0.11, change24hPct: jupPct, marketCapUsd: null, volume24hUsd: null } };
  if (wifPct !== null) s.prices[WIF.mint] = { priceUsd: 1, change24hPct: wifPct, marketCapUsd: null, volume24hUsd: null };
  return s;
}

describe("the reviewer's case: JUP $110 after +10%, WIF $990 with no 24-hour change", () => {
  it("the dollar figure is JUP's own +$10.00, never +$100.00; the percent is against the whole $1,100; one holding is said to be left out", () => {
    const p = buildPortfolio(reviewerWallet(10, null));
    expect(todayLine(p)).toBe("+$10.00 (+0.9%) today");
    expect(p.valueUsd).toBe(1100);
    expect(p.holdings.map((h) => [h.symbol, h.valueUsd, h.change24hPct])).toEqual([
      ["WIF", 990, null],
      ["JUP", 110, 10],
    ]);
    expect(p.change24hPct).toBe(10); // the covered holdings' own change, as stored before (kept for older readers)
    expect(p.change24hUsd).toBe(10);
    expect(p.noChange24h).toBe(1);
    const s = splitHoldings(p);
    expect(s.todayUsd).toBe(10);
    expect(s.changePct).toBeCloseTo((10 / 1090) * 100, 10);
    expect(s.leftOut).toBe(1);
    expect(todayLine(p)).toBe("+$10.00 (+0.9%) today");
    expect(leftOutLine(s.leftOut)).toBe("1 holding has no 24-hour change and is left out of today's move");
  });

  it("the control, WIF flat at 0%: +$10.00 exactly (was +$10.03, from reversing a rounded percent), the same percent, no line", () => {
    const p = buildPortfolio(reviewerWallet(10, 0));
    expect(todayLine(p)).toBe("+$10.00 (+0.9%) today");
    expect(p.change24hPct).toBe(0.92);
    expect(p.change24hUsd).toBe(10);
    expect(p.noChange24h).toBe(0);
    const s = splitHoldings(p);
    expect(s.changePct).toBe(0.92); // every counted holding has a change: the stored percent, exactly as before
    expect(s.leftOut).toBe(0);
    expect(todayLine(p)).toBe("+$10.00 (+0.9%) today");
    expect(leftOutLine(s.leftOut)).toBeNull();
  });

  it("two holdings without a change: the line says so in the plural", () => {
    expect(leftOutLine(2)).toBe("2 holdings have no 24-hour change and are left out of today's move");
    expect(leftOutLine(0)).toBeNull();
  });
});

describe("dust without a 24-hour change", () => {
  it("seven holdings worth a cent each with no change: no line, the stored percent, and they add nothing to the dollar figure", () => {
    const dust = Array.from({ length: 7 }, (_, i) => addr(`mint:dust-${i}`));
    const s = snapshot(
      [{ label: "jup", mint: JUP.mint, amount: 1_000_000_000n, decimals: 6 }, ...dust.map((mint, i) => ({ label: `dust${i}`, mint, amount: 1_000_000n, decimals: 6 }))],
      { markets: [{ ...JUP, priceUsd: 0.11 }, ...dust.map((mint, i) => ({ ...WIF, mint, symbol: `DST${i}`, priceUsd: 0.01 }))], solUsd: 140 },
    );
    s.solLamports = 0;
    s.prices = { [JUP.mint]: { priceUsd: 0.11, change24hPct: 10, marketCapUsd: null, volume24hUsd: null } };
    const p = buildPortfolio(s);
    expect(leftOutLine(splitHoldings(p).leftOut)).toBeNull();
    expect(p.valueUsd).toBe(110.07); // the seven cents are counted in the total, as before
    expect(p.change24hUsd).toBe(10);
    expect(p.noChange24h).toBe(0);
    const split = splitHoldings(p);
    expect(split.changePct).toBe(p.change24hPct);
    expect(todayLine(p)).toBe("+$10.00 (+10.0%) today");
  });
});

describe("what stays as it was", () => {
  it("SOL priced with its change unknown: no day change at all, no dollar figure, no line", () => {
    const s = reviewerWallet(10, 0);
    s.solLamports = 2_000_000_000; // 2 SOL at $140, change unknown (no solChange24hPct)
    const p = buildPortfolio(s);
    expect(p.change24hPct).toBeNull();
    expect(p.change24hUsd).toBeNull();
    const split = splitHoldings(p);
    expect(split).toMatchObject({ changePct: null, todayUsd: null, leftOut: 0 });
    expect(todayLine(p)).toBe("No change to show today");
  });

  it("a look saved before the dollar figure was stored: today's behaviour (the dollar figure from the percent)", () => {
    const p = buildPortfolio(reviewerWallet(10, null));
    const old: Portfolio = { ...p };
    delete old.change24hUsd;
    delete old.noChange24h;
    const s = splitHoldings(old);
    expect(s.changePct).toBe(10);
    expect(s.leftOut).toBe(0);
    expect(s.todayUsd).toBeCloseTo(1100 - 1100 / 1.1, 10);
    expect(todayLine(old)).toBe("+$100.00 (+10.0%) today");
  });

  it("a fully covered wallet with SOL: the same total and percent as before; the dollar figure differs only by the rounding of the percent", () => {
    const s = reviewerWallet(10, -3.5);
    s.solLamports = 2_000_000_000;
    s.solChange24hPct = -2.9;
    const p = buildPortfolio(s);
    expect(p.valueUsd).toBe(1380);
    const before = p.valueUsd! - p.valueUsd! / (1 + p.change24hPct! / 100); // the page's figure until now
    const exact = 280 - 280 / 0.971 + (110 - 110 / 1.1) + (990 - 990 / 0.965);
    expect(p.change24hUsd).toBe(Math.round(exact * 100) / 100);
    expect(p.noChange24h).toBe(0);
    const split = splitHoldings(p);
    expect(split.totalUsd).toBe(1380);
    expect(split.changePct).toBe(p.change24hPct);
    expect(Math.abs(split.todayUsd! - before)).toBeLessThan(0.07);
  });
});
