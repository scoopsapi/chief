// The redesign's pure pieces: the public Breakout record (Breakout's own trades only, public fields only, totals) and
// the market panel (logo addresses kept only when plain https, the 7-day change only from a chart spanning a week).
import { describe, expect, it } from "vitest";
import { breakoutPublic, builderPublic, PUBLIC_TRADES_MAX, tradesByLatest, tradeShownAt } from "../src/core/follow/publicRecord";
import { BUILDER_SERIES_MAX, type FollowState } from "../src/core/follow/contract";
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

describe("the builder's account, public", () => {
  const NOW = Date.parse("2026-12-06T12:00:00.000Z");
  const D = 86_400_000;
  // A full owner state, with everything that must never go public (journal, settings, rules, keys, the owner wallet).
  const state = (o: Partial<FollowState> = {}) =>
    ({
      allowed: true,
      accepted: { at: "2026-11-01T00:00:00.000Z", version: 2 },
      status: "watching",
      problem: null,
      account: { owner: "OWNERwallet1111111111111111111111111111111", settings: "SETTINGS11111111111111111111111111111111111", vault: "VAULT111111111111111111111111111111111111111", chiefKey: "CHIEFkey111", buyPolicy: "BUYp", sellPolicy: "SELLp", guardProgram: "GUARD", stopFlag: "FLAG", lookupTable: "LUT", usdcDailyCapUsd: 50, perSwapMaxUsd: 25, createdAt: "2026-10-01T00:00:00.000Z", createdSignatures: ["sig1"] },
      settings: { paused: false },
      feed: { source: "site", lastEventAt: null, lastCheckedAt: null },
      positions: [{ status: "open" }, { status: "closed" }, { status: "exiting" }],
      journal: [{ ticketId: "t1" }],
      results: [],
      vaultValue: [
        { at: new Date(NOW - 40 * D).toISOString(), usd: 90 },
        { at: new Date(NOW - 2 * D).toISOString(), usd: 101 },
        { at: new Date(NOW - 1 * D).toISOString(), usd: 104 },
      ],
      setup: null,
      vaultBalances: [],
      rules: [{ id: "r1" }],
      money: { putInUsd: 100, takenOutUsd: 5, nowUsd: 104, gainUsd: 9, estimated: false, unpricedOut: false },
      transfers: [],
      ...o,
    }) as unknown as FollowState;

  it("exactly the public fields, picked by name: addresses, status, since, the money, the last 30 days of value, open copies", () => {
    const b = builderPublic(state(), NOW)!;
    expect(Object.keys(b).sort()).toEqual(["nowUsd", "openCopies", "putInUsd", "series", "since", "smartAccount", "status", "takenOutUsd", "vault"]);
    expect(b).toEqual({
      vault: "VAULT111111111111111111111111111111111111111",
      smartAccount: "SETTINGS11111111111111111111111111111111111",
      status: "watching",
      since: "2026-10-01T00:00:00.000Z",
      putInUsd: 100,
      takenOutUsd: 5,
      nowUsd: 104,
      series: [
        { at: new Date(NOW - 2 * D).toISOString(), usd: 101 },
        { at: new Date(NOW - 1 * D).toISOString(), usd: 104 },
      ],
      openCopies: 2,
    });
    const text = JSON.stringify(b);
    for (const secret of ["OWNERwallet", "CHIEFkey", "BUYp", "FLAG", "LUT", "t1", "r1", "sig1", "paused", "accepted"]) expect(text).not.toContain(secret);
  });

  it("no account (or not set up): nothing; no money record yet: the value's last point", () => {
    expect(builderPublic(state({ account: null, status: "not_set_up" }), NOW)).toBeNull();
    const b = builderPublic(state({ money: null }), NOW)!;
    expect([b.putInUsd, b.takenOutUsd, b.nowUsd]).toEqual([0, 0, 104]);
    expect(builderPublic(state({ money: null, vaultValue: [] }), NOW)!.nowUsd).toBeNull();
  });

  it(`a long series is thinned to ${BUILDER_SERIES_MAX} points, oldest first, the first and the last kept`, () => {
    const vaultValue = Array.from({ length: 1500 }, (_, i) => ({ at: new Date(NOW - (1500 - i) * 60_000 * 20).toISOString(), usd: 100 + i / 100 }));
    const b = builderPublic(state({ vaultValue: [...vaultValue].reverse() }), NOW)!;
    expect(b.series).toHaveLength(BUILDER_SERIES_MAX);
    expect(b.series[0]).toEqual(vaultValue[0]);
    expect(b.series[BUILDER_SERIES_MAX - 1]).toEqual(vaultValue[1499]);
    for (let i = 1; i < b.series.length; i++) expect(Date.parse(b.series[i]!.at)).toBeGreaterThan(Date.parse(b.series[i - 1]!.at));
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

describe("Breakout's recent trades, in the order their rows read", () => {
  it("newest first by the time each row shows: bought (still open) or sold", () => {
    const h = (n: number) => new Date(Date.parse("2026-12-06T22:00:00Z") - n * 3600_000).toISOString();
    // As on the live page: each row's time is its latest event, but the record's order was by opening.
    const trades = [
      { seq: 1, sym: "BOME", open: true, openedAt: h(4), closedAt: null },
      { seq: 2, sym: "RAY", open: false, openedAt: h(30), closedAt: h(5) },
      { seq: 3, sym: "PYTH", open: false, openedAt: h(40), closedAt: h(2) },
      { seq: 4, sym: "ORE", open: false, openedAt: h(50), closedAt: h(2.2) },
      { seq: 5, sym: "ORE", open: false, openedAt: h(60), closedAt: h(13) },
    ];
    const sorted = tradesByLatest(trades);
    expect(sorted.map((t) => t.sym)).toEqual(["PYTH", "ORE", "BOME", "RAY", "ORE"]);
    for (let i = 1; i < sorted.length; i++) expect(tradeShownAt(sorted[i - 1])).toBeGreaterThanOrEqual(tradeShownAt(sorted[i]));
    expect(trades.map((t) => t.seq)).toEqual([1, 2, 3, 4, 5]); // the record itself is left as it was
    // A sold trade with no close time reads at its opening, as its row does.
    expect(tradeShownAt({ open: false, openedAt: h(1), closedAt: null })).toBe(Date.parse(h(1)));
  });
});
