// Copy seen on the live examples on Dec 12: "64 small holdings worth $2,503,801 together", check-in lines that say
// "nothing needs you" on someone else's wallet, and "72 regular checks since 1:20 AM" with no date when the first was
// days ago. (The habits line "182 winning sales winning sales" is in behavior.test.ts.)
import { describe, expect, it } from "vitest";
import { checkInLine, checkInLineForOther } from "../src/core/checkin";
import type { Portfolio } from "../src/core/types";
import { clock, clockDated } from "../src/web/ui/format";
import { moreHoldingsLine, SMALL_MORE_USD } from "../src/web/ui/labels";

describe("the holdings past the list", () => {
  it("the tokenized-stocks example: 64 holdings worth $2,503,801 are not small", () => {
    expect(moreHoldingsLine(64, 2_503_801)).toBe("64 more holdings worth $2,503,801 together");
  });

  it("small only under $10 together, and one holding is not 'together'", () => {
    expect(SMALL_MORE_USD).toBe(10);
    expect(moreHoldingsLine(3, 0.42)).toBe("3 small holdings worth $0.42 together");
    expect(moreHoldingsLine(3, 9.99)).toBe("3 small holdings worth $9.99 together");
    expect(moreHoldingsLine(3, 10)).toBe("3 more holdings worth $10.00 together");
    expect(moreHoldingsLine(1, 0.05)).toBe("1 small holding worth $0.05");
    expect(moreHoldingsLine(1, 40)).toBe("1 more holding worth $40.00");
  });
});

const portfolio = (n: number, valueUsd: number): Portfolio => ({
  asOf: "2026-12-12T06:00:00.000Z",
  valueUsd,
  change24hPct: null,
  holdings: Array.from({ length: n }, (_, i) => ({ mint: `m${i}`, symbol: `T${i}`, name: null, amount: 1, priceUsd: 1, valueUsd: 1, change24hPct: null, avgBuyUsd: null, vsBuyPct: null })),
  more: { count: 0, valueUsd: 0 },
  unpriced: 0,
  callIds: [],
});

describe("a check-in line on someone else's wallet", () => {
  it("the owner's own line is unchanged", () => {
    expect(checkInLine({ portfolio: portfolio(4, 471.72), previousValueUsd: 470.3, needsYou: 0 })).toBe("Watched 4 holdings · $471.72, +0.3% since the last check · nothing needs you");
    expect(checkInLine({ portfolio: portfolio(4, 471.72), previousValueUsd: null, needsYou: 2, viewer: "owner", ordersTripped: ["keep 1 SOL"] })).toBe("Watched 4 holdings · $471.72 · your order “keep 1 SOL” tripped · 2 things need you");
  });

  it("an example's or a looked-up wallet's line names this wallet's owner, never you", () => {
    expect(checkInLine({ portfolio: portfolio(4, 471.72), previousValueUsd: 470.3, needsYou: 0, viewer: "other" })).toBe("Watched 4 holdings · $471.72, +0.3% since the last check · nothing needs this wallet's owner");
    expect(checkInLine({ portfolio: portfolio(4, 471.72), previousValueUsd: null, needsYou: 1, viewer: "other" })).toBe("Watched 4 holdings · $471.72 · 1 thing needs this wallet's owner");
    expect(checkInLine({ portfolio: portfolio(4, 471.72), previousValueUsd: null, needsYou: 3, viewer: "other", ordersTripped: ["keep 1 SOL"] })).toBe("Watched 4 holdings · $471.72 · its order “keep 1 SOL” tripped · 3 things need this wallet's owner");
  });

  it("a line stored before reads the same way on someone else's wallet; only code's own endings change", () => {
    expect(checkInLineForOther("Watched 4 holdings · $471.72, +0.3% since the last check · nothing needs you")).toBe("Watched 4 holdings · $471.72, +0.3% since the last check · nothing needs this wallet's owner");
    expect(checkInLineForOther("Watched 4 holdings · $471.72 · 1 thing needs you")).toBe("Watched 4 holdings · $471.72 · 1 thing needs this wallet's owner");
    expect(checkInLineForOther("YOU +12.0% in 15 min, so I looked into why · Watched 4 holdings · $471.72 · your order “keep 1 SOL” tripped · 2 things need you")).toBe(
      "YOU +12.0% in 15 min, so I looked into why · Watched 4 holdings · $471.72 · its order “keep 1 SOL” tripped · 2 things need this wallet's owner",
    );
    // A line written for someone else already, or any other text, is left as it is.
    for (const l of ["Watched 4 holdings · $471.72 · nothing needs this wallet's owner", "Bought 1 SOL for you", "the run failed"]) expect(checkInLineForOther(l)).toBe(l);
    // Every line the code writes for someone else is a fixed point.
    for (const needsYou of [0, 1, 2]) {
      const other = checkInLine({ portfolio: portfolio(2, 10), previousValueUsd: 9, needsYou, viewer: "other" });
      expect(checkInLineForOther(checkInLine({ portfolio: portfolio(2, 10), previousValueUsd: 9, needsYou }))).toBe(other);
      expect(other).not.toMatch(/\b(you|your)\b/i);
    }
  });
});

describe("the Activity header's time", () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime(); // Dec 12, 3 PM local
  it("today: the time alone", () => {
    const iso = new Date(2026, 11, 12, 1, 20).toISOString();
    expect(clockDated(iso, now)).toBe(clock(iso));
  });
  it("another day: the date too (Dec 9, 1:20 AM), and the year when it is not this year", () => {
    const iso = new Date(2026, 11, 9, 1, 20).toISOString();
    expect(clockDated(iso, now)).toBe(`${new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" })}, ${clock(iso)}`);
    expect(clockDated(iso, now)).not.toBe(clock(iso));
    const old = new Date(2025, 11, 31, 23, 0).toISOString();
    expect(clockDated(old, now)).toContain("2025");
  });
});
