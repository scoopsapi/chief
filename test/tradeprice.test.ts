// The Trade tab's two price lines: the token's price and its age (the price the wallet's row is valued at), and, once
// quoted, the price this trade gives per token. Never "$0", a made-up dollar figure or a price in exponent form.
import { describe, expect, it } from "vitest";
import { holdingRows } from "../src/core/portfolio";
import { perToken, priceLine, tradePriceLine } from "../src/web/ui/TradePanel";
import { usd } from "../src/web/ui/format";
import { addr, market, snapshot } from "./support/wallet";

const NB = " ";
const plain = (s: string | null) => s?.replace(/ /g, " ") ?? null;
const NOW = Date.parse("2026-12-15T12:00:00Z");
const SIX_MIN_AGO = new Date(NOW - 6 * 60_000).toISOString();

const NOS = addr("mint:NOS");
const TINY = addr("mint:TINY");
const XSTK = addr("mint:XSTK"); // a scaled Token-2022 token, shown at twice its raw amount

describe("the line at the top of the Trade tab", () => {
  const rows = holdingRows(
    snapshot(
      [
        { label: "nos", mint: NOS, amount: 20_797_123_456n, decimals: 6 },
        { label: "tiny", mint: TINY, amount: 1_000_000_000_000n, decimals: 6 }, // 1,000,000 tokens
        { label: "xstk", mint: XSTK, program: "token-2022", amount: 50_000_000n, decimals: 6, uiAmount: 100 }, // 50 raw shown as 100
      ],
      { markets: [market(NOS, "NOS", 0.2744, 1_000_000), market(TINY, "TINY", 0.00000123, 50_000), market(XSTK, "XSTK", 10, 1_000_000)] },
    ),
  );
  const row = (mint: string) => rows.find((r) => r.mint === mint)!;

  it("shows the price the row is valued at, with how old it is, and nothing else", () => {
    const h = row(NOS);
    const line = priceLine(h, SIX_MIN_AGO, NOW);
    expect(plain(line)).toBe("NOS price $0.2744 (6 min ago)");
    expect(line).toBe(`NOS price ${usd(h.priceUsd!)} (6${NB}min${NB}ago)`);
    expect(h.valueUsd).toBe(Math.round(h.amount * h.priceUsd! * 100) / 100); // the row's value is its amount at this price
  });

  it("a very small price keeps its digits", () => {
    expect(plain(priceLine(row(TINY), SIX_MIN_AGO, NOW))).toBe("TINY price $0.00000123 (6 min ago)");
  });

  it("a scaled holding: the price is per shown token, so the shown amount times it is the row's value, to the cent", () => {
    const h = row(XSTK);
    expect(h.uiScale).toBe(2);
    expect(h.amount).toBe(100);
    expect(h.amount * h.priceUsd!).toBeCloseTo(h.valueUsd!, 2);
    expect(plain(priceLine(h, SIX_MIN_AGO, NOW))).toBe("XSTK price $10.00 (6 min ago)");
  });

  it("no price: says so in plain words, with no dollar figure at all (never $0)", () => {
    for (const priceUsd of [null, 0, Number.NaN]) {
      const line = priceLine({ symbol: "NOS", priceUsd }, SIX_MIN_AGO, NOW);
      expect(plain(line)).toBe("No price for NOS right now");
      expect(line).not.toContain("$");
    }
  });

  it("no time for the look: the price is shown without an age; no symbol: just Price", () => {
    expect(plain(priceLine(row(NOS), undefined, NOW))).toBe("NOS price $0.2744");
    expect(plain(priceLine({ symbol: null, priceUsd: 0.2744 }, SIX_MIN_AGO, NOW))).toBe("Price $0.2744 (6 min ago)");
  });
});

describe("the price this trade gives per token", () => {
  const base = { symbol: "NOS", solPrice: 140 } as const;

  it("a sale for USDC: dollars received divided by tokens sold, and nothing else (no gap words)", () => {
    expect(plain(tradePriceLine({ ...base, side: "sell", quote: "USDC", inUi: 1000, outUi: 273.1 }))).toBe("This trade's price: $0.2731 per NOS.");
  });

  it("a buy with USDC: dollars spent divided by tokens received", () => {
    expect(plain(tradePriceLine({ ...base, side: "buy", quote: "USDC", inUi: 100, outUi: 362.1 }))).toBe("This trade's price: $0.2762 per NOS.");
  });

  it("against SOL with SOL's price known: in dollars at that price", () => {
    // 1000 NOS for 1.95 SOL at $140 = $273 → $0.273 each
    expect(plain(tradePriceLine({ ...base, side: "sell", quote: "SOL", inUi: 1000, outUi: 1.95 }))).toBe("This trade's price: $0.2730 per NOS.");
  });

  it("against SOL with no SOL price: in SOL, never a dollar figure", () => {
    for (const solPrice of [null, 0]) {
      const line = tradePriceLine({ ...base, solPrice, side: "sell", quote: "SOL", inUi: 1000, outUi: 1.95 });
      expect(plain(line)).toBe("This trade's price: 0.00195 SOL per NOS.");
      expect(line).not.toContain("$");
    }
  });

  it("a very small price keeps its digits, in dollars and in SOL, never in exponent form", () => {
    expect(plain(tradePriceLine({ ...base, symbol: "TINY", side: "sell", quote: "USDC", inUi: 1_000_000, outUi: 1.23 }))).toBe("This trade's price: $0.00000123 per TINY.");
    expect(plain(tradePriceLine({ ...base, symbol: "DUST", side: "sell", quote: "USDC", inUi: 10_000_000, outUi: 1.234 }))).toBe("This trade's price: $0.000000123 per DUST.");
    const sol = plain(tradePriceLine({ ...base, symbol: "TINY", solPrice: null, side: "buy", quote: "SOL", inUi: 0.01, outUi: 1_000_000 }));
    expect(sol).toBe("This trade's price: 0.00000001 SOL per TINY.");
  });

  it("a scaled token: the quote's shown amounts give the shown price (50 shown sold for 500 USDC is $10.00 each)", () => {
    expect(plain(tradePriceLine({ ...base, symbol: "XSTK", side: "sell", quote: "USDC", inUi: 50, outUi: 500 }))).toBe("This trade's price: $10.00 per XSTK.");
  });

  it("no amounts: no line", () => {
    expect(tradePriceLine({ ...base, side: "sell", quote: "USDC", inUi: 0, outUi: 1 })).toBeNull();
    expect(tradePriceLine({ ...base, side: "buy", quote: "USDC", inUi: 1, outUi: 0 })).toBeNull();
  });
});

describe("a price for one token, in the two new lines", () => {
  it("under $0.000001: plain digits, never exponent form (the shared usd() would write $1.23e-7)", () => {
    expect(perToken(0.0000001234)).toBe("$0.000000123");
    expect(perToken(0.00000001)).toBe("$0.00000001");
    expect(usd(0.0000001234)).toBe("$1.23e-7"); // why the helper exists; usd() itself is left as it is
    expect(plain(priceLine({ symbol: "DUST", priceUsd: 0.0000001234 }, SIX_MIN_AGO, NOW))).toBe("DUST price $0.000000123 (6 min ago)");
  });

  it("a normal price is the shared usd()'s own figure", () => {
    for (const n of [0.2744, 0.52, 0.00000123, 0.000001, 1.81, 251.1, 98_000]) expect(perToken(n)).toBe(usd(n));
    expect(perToken(0.2744)).toBe("$0.2744");
    expect(perToken(251.1)).toBe("$251.10");
  });

  it("no price, zero or not a number: none", () => {
    for (const n of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(perToken(n)).toBeNull();
  });
});
