// The redesign's pure pieces: the public Breakout record (Breakout's own trades only, public fields only, totals) and
// the market panel (logo addresses kept only when plain https, the 7-day change only from a chart spanning a week).
import { describe, expect, it } from "vitest";
import { breakoutPublic, PUBLIC_TRADES_MAX } from "../src/core/follow/publicRecord";
import { buildMarketPanel, safeLogo } from "../src/core/follow/marketPanel";
import { BREAKOUT_MINT, siteBody, siteCard } from "./e2e/support/follow";

describe("the public Breakout record", () => {
  it("only Breakout's trades, newest first, at most PUBLIC_TRADES_MAX, with totals over the closed ones", () => {
    const cards = Array.from({ length: PUBLIC_TRADES_MAX + 5 }, (_, i) => siteCard(i + 1, { open: i > 0, closedAt: i === 0 ? "2026-12-01T00:00:00.000Z" : null, pnlUsd: i === 0 ? -2 : null, inUsd: 50 }));
    const r = breakoutPublic(siteBody([...cards, siteCard(999, { profile: "memes" })]), "2026-12-05T00:00:00.000Z");
    expect(r.trades).toHaveLength(PUBLIC_TRADES_MAX);
    expect(r.trades.some((t) => t.seq === 999)).toBe(false);
    expect(r.totals).toEqual({ closed: 1, open: PUBLIC_TRADES_MAX + 4, wins: 0, winRatePct: 0, pnlUsd: -2, inUsd: 50 });
    expect(r.readAt).toBe("2026-12-05T00:00:00.000Z");
    // Public fields only: nothing beyond what site.json publishes about the trade.
    for (const t of r.trades) expect(Object.keys(t).sort()).toEqual(["closedAt", "exitReason", "inUsd", "mint", "open", "openedAt", "plan", "pnlPct", "pnlUsd", "seq", "symbol"]);
  });
  it("an unreadable site gives an empty record, never an error", () => {
    expect(breakoutPublic(null, "x").totals).toEqual({ closed: 0, open: 0, wins: 0, winRatePct: null, pnlUsd: 0, inUsd: 0 });
  });
});

describe("the market panel", () => {
  const hour = 3600;
  const t0 = Date.parse("2026-11-28T00:00:00.000Z") / 1000;
  const week = Array.from({ length: 169 }, (_, i) => [t0 + i * hour, 1, 1, 1, 1 + i / 168, 10]);
  it("chart oldest first; the 7-day change from the first close to today's price", () => {
    const p = buildMarketPanel({ mint: BREAKOUT_MINT, at: "now", market: { symbol: "BRK", name: "Breakout <b>Token</b>", priceUsd: 2.5 }, change24hPct: 4.06, infoAttributes: { image_url: "https://coin-images.coingecko.com/x.png" }, candles: [...week].reverse() });
    expect(p.chart).toHaveLength(168);
    expect(Date.parse(p.chart[0].at)).toBeLessThan(Date.parse(p.chart[167].at));
    expect(p.change7dPct).toBe(Math.round(((2.5 - p.chart[0].usd) / p.chart[0].usd) * 1000) / 10);
    expect(p.change24hPct).toBe(4.1);
    expect(p.name).toBe("Breakout bToken/b"); // angle brackets dropped; the page escapes text anyway
    expect(p.logoUrl).toBe("https://coin-images.coingecko.com/x.png");
  });
  it("no 7-day change from a chart shorter than 6 days; the price falls back to the last close", () => {
    const p = buildMarketPanel({ mint: BREAKOUT_MINT, at: "now", market: null, change24hPct: null, infoAttributes: null, candles: week.slice(0, 48) });
    expect(p.change7dPct).toBeNull();
    expect(p.priceUsd).toBe(p.chart.at(-1)!.usd);
    expect(p.logoUrl).toBeNull();
  });
  it("logos: plain https only", () => {
    for (const bad of ["http://x.com/a.png", "javascript:alert(1)", "data:image/png;base64,AA", "https://u:p@x.com/a.png", "https://x.com/missing.png", 5, null]) expect(safeLogo(bad), String(bad)).toBeNull();
    expect(safeLogo("https://assets.coingecko.com/a.png?1")).toBe("https://assets.coingecko.com/a.png?1");
  });
});
