// whyFits: a stored "why it moved" sits beside a holding only while its words still fit the 24-hour change shown there.
import { describe, expect, it } from "vitest";
import type { HoldingWhy } from "../src/core/types";
import { WHY_DRIFT_PCT, WHY_FLAT_PCT, WHY_SHOWN_MS, WHY_VERSION, whyFits } from "../src/core/whyFresh";

const NOW = Date.parse("2026-12-06T22:00:00Z");
const look = (changePct: number | null, verdict = "SOL rose with the wider market (+8.3% over the day).", hoursAgo = 2): HoldingWhy => ({
  v: WHY_VERSION,
  mint: "So11111111111111111111111111111111111111112",
  at: new Date(NOW - hoursAgo * 3600_000).toISOString(),
  windowMinutes: 1440,
  changePct,
  verdict,
  also: [],
  checked: [],
  callIds: [],
});
const fits = (w: HoldingWhy | undefined, now: number | null) => whyFits(w, now, NOW);

describe("whyFits", () => {
  it("fits the same move, and a move close to it", () => {
    expect(fits(look(8.3), 8.3)).toBe(true);
    expect(fits(look(8.3), 6.0)).toBe(true); // 2.3 points off: under 3
    expect(fits(look(40), 30)).toBe(true); // 10 points off, but a quarter of the move: still that story
  });

  it("does not fit a move that reversed, outside the flat band", () => {
    expect(fits(look(8.3), -2)).toBe(false);
    expect(fits(look(-5), 1.5)).toBe(false);
    // The live case: "+8.3% over the day" beside −0.8% today (inside the flat band, but 9 points and over half away).
    expect(fits(look(8.3), -0.8)).toBe(false);
  });

  it("treats moves inside the flat band as having no direction", () => {
    expect(WHY_FLAT_PCT).toBe(1);
    expect(fits(look(0.1, "A small move for one day (+0.1%): nothing stands out."), -0.1)).toBe(true);
    expect(fits(look(0.8, "A small move for one day (+0.8%): nothing stands out."), -0.9)).toBe(true);
    expect(fits(look(1.5, "A small move for one day (+1.5%): nothing stands out."), -1.5)).toBe(false); // both outside: a flip
  });

  it("does not fit a move that drifted more than 3 points and more than half away", () => {
    expect(WHY_DRIFT_PCT).toBe(3);
    expect(fits(look(8.3), 4.2)).toBe(true); // 4.1 off: over 3, but just under half of 8.3
    expect(fits(look(8.3), 4.0)).toBe(false); // 4.3 off: over 3 and over half
    expect(fits(look(8.3), 13)).toBe(false); // the other way: 4.7 off
    expect(fits(look(40), 19)).toBe(false); // 21 off, over half of 40
    expect(fits(look(0.5, "A small move for one day (+0.5%): nothing stands out."), 5)).toBe(false); // "small" beside +5%
    expect(fits(look(2), 0.9)).toBe(true); // 1.1 off: half, but under 3 points
  });

  it("with an unknown change, shows only words that name no number", () => {
    expect(fits(look(null), 5)).toBe(false);
    expect(fits(look(5), null)).toBe(false);
    expect(fits(look(null, "No clear cause found in what CoinGecko shows."), 5)).toBe(true);
    expect(fits(look(5, "No clear cause found in what CoinGecko shows."), null)).toBe(true);
  });

  it("is shown for at most 12 hours, and never with nothing stored", () => {
    expect(WHY_SHOWN_MS).toBe(12 * 3600_000);
    expect(fits(look(8.3, undefined, 11.9), 8.3)).toBe(true);
    expect(fits(look(8.3, undefined, 12), 8.3)).toBe(false);
    expect(fits(look(8.3, undefined, -0.05), 8.3)).toBe(true); // three minutes "ahead": a clock difference
    expect(fits(look(8.3, undefined, -1), 8.3)).toBe(false);
    expect(fits(undefined, 8.3)).toBe(false);
  });
});
