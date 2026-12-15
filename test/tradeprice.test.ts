// The Trade tab's two price lines: the token's price and what you hold of it (the same figures as the wallet's row),
// and, once quoted, the price this trade gives per token. Never "$0" or a made-up dollar figure.
import { describe, expect, it } from "vitest";
import { holdingRows } from "../src/core/portfolio";
import { holdingLine, tradePriceLine } from "../src/web/ui/TradePanel";
import { money, tokenAmount, usd } from "../src/web/ui/format";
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

  it("shows the row's own figures: its price, its amount as the row writes it, and its value as the row writes it", () => {
    const h = row(NOS);
    const line = holdingLine(h, SIX_MIN_AGO, NOW);
    expect(plain(line)).toBe("NOS price $0.2744 (6 min ago) · You hold 20,797 NOS, worth $5,706.73");
    // The row prints tokenAmount(h.amount) and money(h.valueUsd): the very same strings.
    expect(line).toContain(`${tokenAmount(h.amount)}${NB}NOS`);
    expect(line).toContain(money(h.valueUsd));
    expect(line).toContain(usd(h.priceUsd!));
  });

  it("a very small price keeps its digits, and its value is the row's", () => {
    const h = row(TINY);
    expect(plain(holdingLine(h, SIX_MIN_AGO, NOW))).toBe(`TINY price $0.00000123 (6 min ago) · You hold 1M TINY, worth ${money(h.valueUsd)}`);
    expect(money(h.valueUsd)).toBe("$1.23");
  });

  it("a scaled holding: the shown amount times the price is the row's value, to the cent", () => {
    const h = row(XSTK);
    expect(h.uiScale).toBe(2);
    expect(h.amount).toBe(100);
    expect(h.amount * h.priceUsd!).toBeCloseTo(h.valueUsd!, 2);
    expect(plain(holdingLine(h, SIX_MIN_AGO, NOW))).toBe("XSTK price $10.00 (6 min ago) · You hold 100 XSTK, worth $1,000.00");
  });

  it("no price: says so in plain words, with no dollar figure at all (never $0)", () => {
    for (const priceUsd of [null, 0, Number.NaN]) {
      const line = holdingLine({ symbol: "NOS", priceUsd, amount: 20_797.12, valueUsd: null }, SIX_MIN_AGO, NOW);
      expect(plain(line)).toBe("No price for NOS right now · You hold 20,797 NOS");
      expect(line).not.toContain("$");
    }
  });

  it("no time for the look: the price is shown without an age", () => {
    expect(plain(holdingLine(row(NOS), undefined, NOW))).toBe("NOS price $0.2744 · You hold 20,797 NOS, worth $5,706.73");
  });
});

describe("the price this trade gives per token", () => {
  const base = { symbol: "NOS", gapPct: 0.5, solPrice: 140 } as const;

  it("a sale for USDC: dollars received divided by tokens sold, with the quote's own gap", () => {
    expect(plain(tradePriceLine({ ...base, side: "sell", quote: "USDC", inUi: 1000, outUi: 273.1 }))).toBe("This trade's price: $0.2731 per NOS, 0.5% away from CoinGecko's price.");
  });

  it("a buy with USDC: dollars spent divided by tokens received", () => {
    expect(plain(tradePriceLine({ ...base, side: "buy", quote: "USDC", inUi: 100, outUi: 362.1 }))).toBe("This trade's price: $0.2762 per NOS, 0.5% away from CoinGecko's price.");
  });

  it("against SOL with SOL's price known: in dollars at that price", () => {
    // 1000 NOS for 1.95 SOL at $140 = $273 → $0.273 each
    expect(plain(tradePriceLine({ ...base, side: "sell", quote: "SOL", inUi: 1000, outUi: 1.95 }))).toBe("This trade's price: $0.2730 per NOS, 0.5% away from CoinGecko's price.");
  });

  it("against SOL with no SOL price: in SOL, never a dollar figure", () => {
    for (const solPrice of [null, 0]) {
      const line = tradePriceLine({ ...base, solPrice, side: "sell", quote: "SOL", inUi: 1000, outUi: 1.95 });
      expect(plain(line)).toBe("This trade's price: 0.00195 SOL per NOS, 0.5% away from CoinGecko's price.");
      expect(line).not.toContain("$");
    }
  });

  it("a very small price keeps its digits, in dollars and in SOL", () => {
    expect(plain(tradePriceLine({ ...base, symbol: "TINY", side: "sell", quote: "USDC", inUi: 1_000_000, outUi: 1.23 }))).toBe("This trade's price: $0.00000123 per TINY, 0.5% away from CoinGecko's price.");
    const sol = plain(tradePriceLine({ ...base, symbol: "TINY", solPrice: null, side: "buy", quote: "SOL", inUi: 0.01, outUi: 1_000_000 }));
    expect(sol).toBe("This trade's price: 0.00000001 SOL per TINY, 0.5% away from CoinGecko's price.");
  });

  it("a scaled token: the quote's shown amounts give the shown price (50 shown sold for 500 USDC is $10.00 each)", () => {
    expect(plain(tradePriceLine({ ...base, symbol: "XSTK", gapPct: 0, side: "sell", quote: "USDC", inUi: 50, outUi: 500 }))).toBe("This trade's price: $10.00 per XSTK, the same as CoinGecko's price.");
  });

  it("no gap known: the price alone; no amounts: no line", () => {
    expect(plain(tradePriceLine({ ...base, gapPct: null, side: "sell", quote: "USDC", inUi: 1000, outUi: 273.1 }))).toBe("This trade's price: $0.2731 per NOS.");
    expect(tradePriceLine({ ...base, side: "sell", quote: "USDC", inUi: 0, outUi: 1 })).toBeNull();
    expect(tradePriceLine({ ...base, side: "buy", quote: "USDC", inUi: 1, outUi: 0 })).toBeNull();
  });
});
