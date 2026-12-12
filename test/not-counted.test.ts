// A holding priced by a market with almost no money in it is not counted (core/spam.ts thinMarketReason). Dec 12: the
// main example wallet's total jumped from about $7,000 to $17,950 because it holds 7.7M DacityCoin shown at $11,448,
// while all of that token's pools together held $2.48 (its top pool claimed $5.8M; no trades in 24 hours).
import { describe, expect, it } from "vitest";
import { briefFacts, templateLines, type BriefInput } from "../src/core/brief";
import { checkInLine } from "../src/core/checkin";
import { exit } from "../src/core/detectors";
import { readOrder, walletValue } from "../src/core/detectors/orders";
import { rwa } from "../src/core/detectors/rwa";
import { buildPortfolio, comparableThenUsd, holdingRows, thinMarketMints, toStored, type StoredSnapshot } from "../src/core/portfolio";
import { hiddenReason, isHidden, KNOWN_TICKERS, THIN_MARKET_MIN_USD, THIN_MARKET_MULTIPLE, thinMarketReason } from "../src/core/spam";
import { DEFAULT_THRESHOLDS as T, type WalletSnapshot } from "../src/core/types";
import { splitHoldings } from "../src/web/ui/spam";
import { addr, info, JUP, market, snapshot } from "./support/wallet";

const DAC = "ByVao5RJdXiRYFv6tSiREyyHD56Wd63n4VmwCBDTezLj";
const SOL = KNOWN_TICKERS.SOL[0];
const USDC = KNOWN_TICKERS.USDC[0];
const USDT = KNOWN_TICKERS.USDT[0];

/**
 * The Dec 12 wallet, in round numbers: 1.5 SOL at $140 ($210, +1% today), 13,580 JUP at $0.50 ($6,790, +2%), and
 * 7.7M DacityCoin at a price that makes it $11,448 (+900% today, which must move nothing), its reserve $2.48.
 */
function dec12(): WalletSnapshot {
  const s = snapshot(
    [
      { label: "jup", mint: JUP.mint, amount: 13_580_000_000n, decimals: 6 },
      { label: "dac", mint: DAC, amount: 7_700_000_000_000n, decimals: 6 },
    ],
    { markets: [{ ...JUP, priceUsd: 0.5, reserveUsd: 5_000_000 }, market(DAC, "DacityCoin", 11_448 / 7_700_000, 2.48)], info: [info(DAC, { top10Pct: 99.8, mintAuthority: "yes" })] },
  );
  s.solChange24hPct = 1;
  s.prices = {
    [JUP.mint]: { priceUsd: 0.5, change24hPct: 2, marketCapUsd: null, volume24hUsd: null },
    [DAC]: { priceUsd: 11_448 / 7_700_000, change24hPct: 900, marketCapUsd: null, volume24hUsd: null },
  };
  return s;
}

describe("the rule", () => {
  it("the Dec 12 case: $11,448 against a $2.48 reserve is not counted, with the reason in plain words", () => {
    expect(thinMarketReason({ mint: DAC, valueUsd: 11_448, reserveUsd: 2.48 })).toBe("its market holds about $2, so its price is not real money");
    expect(isHidden({ mint: DAC, symbol: "DacityCoin", valueUsd: 11_448, reserveUsd: 2.48 })).toBe(true);
  });

  it("boundaries: more than 50 times the reserve, at least $1, and a known reserve", () => {
    expect(THIN_MARKET_MULTIPLE).toBe(50);
    expect(THIN_MARKET_MIN_USD).toBe(1);
    const m = addr("mint:thin");
    expect(thinMarketReason({ mint: m, valueUsd: 100, reserveUsd: 2 })).toBeNull(); // exactly 50 times: counted
    expect(thinMarketReason({ mint: m, valueUsd: 100.01, reserveUsd: 2 })).toBe("its market holds about $2, so its price is not real money"); // just over
    expect(thinMarketReason({ mint: m, valueUsd: 0.99, reserveUsd: 0 })).toBeNull(); // under $1: never caught
    expect(thinMarketReason({ mint: m, valueUsd: 1, reserveUsd: 0 })).toBe("its market holds less than $1, so its price is not real money"); // a known $0 reserve
    expect(thinMarketReason({ mint: m, valueUsd: 1_000_000, reserveUsd: null })).toBeNull(); // unknown: never caught
    expect(thinMarketReason({ mint: m, valueUsd: 1_000_000 })).toBeNull(); // absent (a row from before the field): unknown
    expect(thinMarketReason({ mint: m, valueUsd: null, reserveUsd: 0 })).toBeNull(); // no value: nothing to count anyway
    expect(thinMarketReason({ mint: m, valueUsd: 5_000_000, reserveUsd: 12_345.6 })).toBe("its market holds about $12,346, so its price is not real money");
  });

  it("SOL, USDC and USDT are never caught, by mint", () => {
    for (const mint of [SOL, USDC, USDT]) expect(thinMarketReason({ mint, valueUsd: 1_000_000, reserveUsd: 0 }), mint).toBeNull();
  });

  it("a real thin market still counts: $801,000 against a $292,000 reserve", () => {
    expect(thinMarketReason({ mint: addr("mint:spyx"), valueUsd: 801_000, reserveUsd: 292_000 })).toBeNull();
  });

  it("a name that looks like spam gives its own reason first", () => {
    expect(hiddenReason({ mint: addr("mint:x"), symbol: "VISIT-SOLGIFT.COM", valueUsd: 500, reserveUsd: 1 })).toBe("a web address in its name");
    expect(hiddenReason({ mint: addr("mint:y"), symbol: "OK", valueUsd: 500, reserveUsd: 100 })).toBeNull();
  });
});

describe("the wallet without it", () => {
  it("the Dec 12 wallet: the total, the day change and the list leave DacityCoin out; it is shown apart with its reserve", () => {
    const s = dec12();
    const rows = holdingRows(s);
    expect(rows.find((r) => r.mint === DAC)).toMatchObject({ valueUsd: 11_448, reserveUsd: 2.48 });
    const p = buildPortfolio(s);
    expect(p.valueUsd).toBe(7000);
    expect(p.holdings.map((h) => h.symbol)).toEqual(["JUP", "SOL"]);
    expect(p.more).toEqual({ count: 0, valueUsd: 0 });
    expect(p.hidden!.map((h) => [h.mint, h.valueUsd])).toEqual([[DAC, 11_448]]);
    expect(hiddenReason(p.hidden![0])).toBe("its market holds about $2, so its price is not real money");
    // 24 hours ago: SOL 210 / 1.01 and JUP 6,790 / 1.02; DacityCoin's +900% is in neither side.
    expect(p.change24hPct).toBe(Math.round(((7000 / (210 / 1.01 + 6790 / 1.02) - 1) * 100) * 100) / 100);
    // The page's own split agrees.
    expect(splitHoldings(p)).toMatchObject({ totalUsd: 7000, changePct: p.change24hPct, hidden: p.hidden });
    expect(thinMarketMints(s)).toEqual(new Set([DAC]));
  });

  it("with a reserve of $292,000 the same holding counts (and so does it with no reserve known)", () => {
    for (const reserveUsd of [292_000, null]) {
      const s = dec12();
      s.markets[DAC] = { ...s.markets[DAC], reserveUsd };
      const p = buildPortfolio(s);
      expect(p.valueUsd, String(reserveUsd)).toBe(18_448);
      expect(p.hidden).toEqual([]);
      expect(p.holdings[0].mint).toBe(DAC);
    }
  });

  it("the summary on the first look after the rule: what DacityCoin was 'worth' is not read as a loss", () => {
    const s = dec12();
    const p = buildPortfolio(s);
    // The look before the rule counted DacityCoin: $18,448 then, stored without a `hidden` list (stored before Dec 12).
    const then: StoredSnapshot = {
      at: "2026-12-03T02:00:00.000Z",
      valueUsd: 18_348,
      rows: [
        { mint: DAC, symbol: "DacityCoin", amount: 7_700_000, priceUsd: 11_448 / 7_700_000, valueUsd: 11_448 },
        { mint: JUP.mint, symbol: "JUP", amount: 13_580, priceUsd: 0.49, valueUsd: 6_654.2 },
        { mint: SOL, symbol: "SOL", amount: 1.5, priceUsd: 163.87, valueUsd: 245.8 },
      ],
    };
    expect(comparableThenUsd(then, p)).toBe(6900);
    const input: BriefInput = { now: p, rows: holdingRows(s), then, since: then.at, ordersTripped: [], needsYou: 0, cleanup: null, at: s.asOf, viewer: "other" };
    const b = briefFacts(input);
    expect(b.thenUsd).toBe(6900);
    expect(b.changePct).toBeCloseTo((100 / 6900) * 100, 6);
    expect(templateLines(input)[0]).toBe("This wallet is $7,000.00, +$100.00 (+1.4%) since it was last looked at.");
    expect(b.facts.find((f) => f.label === "what it was worth when it was last looked at")?.display).toBe("$6,900.00");
    // The check-in line compares the same way.
    expect(checkInLine({ portfolio: p, previousValueUsd: comparableThenUsd(then, p), needsYou: 0 })).toBe("Watched 2 holdings · $7,000.00, +1.4% since the last check · nothing needs you");
  });

  it("stored snapshots keep what they left out; a token counted again goes back on the earlier total", () => {
    const s = dec12();
    const p = buildPortfolio(s);
    const stored = toStored(p, holdingRows(s));
    expect(stored.valueUsd).toBe(7000);
    expect(stored.hidden).toEqual([DAC]);
    expect(stored.rows.map((r) => r.mint)).toContain(DAC);
    // Later its market fills up: it counts now, and the earlier total gets it back, so only its price move shows.
    const later = dec12();
    later.markets[DAC] = { ...later.markets[DAC], reserveUsd: 1_000_000 };
    const q = buildPortfolio(later);
    expect(q.valueUsd).toBe(18_448);
    expect(comparableThenUsd(stored, q)).toBe(18_448);
    // Spam by name in a snapshot without the list: taken as left out then too (the rule since Dec 5), so no change.
    const spam = addr("mint:spam");
    const old: StoredSnapshot = { at: stored.at, valueUsd: 7000, rows: [{ mint: spam, symbol: "VISIT-SOLGIFT.COM", amount: 1, priceUsd: 300, valueUsd: 300 }] };
    expect(comparableThenUsd(old, { hidden: [{ ...p.holdings[0], mint: spam, symbol: "VISIT-SOLGIFT.COM" }] })).toBe(7000);
    expect(comparableThenUsd({ ...old, valueUsd: null }, p)).toBeNull();
  });
});

describe("no card on what it is 'worth'", () => {
  it("no exit card, though it shows two warning signs and $11,448; the same token with a real market gets one", () => {
    const s = dec12();
    expect(exit(s, T).candidates).toEqual([]);
    const real = dec12();
    real.markets[DAC] = { ...real.markets[DAC], reserveUsd: 1_000_000 };
    expect(exit(real, T).candidates.map((c) => c.subject.mint)).toEqual([DAC]);
  });

  it("no tokenized-stock card", () => {
    const s = dec12();
    s.rwa = { [DAC]: { mint: DAC, rwaId: "x", name: "X", issuer: "I", otherIssuers: [], priceUsd: 11_448 / 7_700_000, referenceUsd: null, callIds: [] } };
    expect(rwa(s, T).candidates).toEqual([]);
    s.markets[DAC] = { ...s.markets[DAC], reserveUsd: 1_000_000 };
    expect(rwa(s, T).candidates).toHaveLength(1);
  });

  it("a standing order's wallet value and wide scopes leave it out; an order naming it still covers it", () => {
    const s = dec12();
    expect(walletValue(s)!.usd).toBeCloseTo(7000, 6);
    // "No token over 50% of my wallet": JUP is 97% of $7,000; DacityCoin is not looked at.
    const wide = readOrder({ type: "max_share", scope: { kind: "any_token" }, maxPct: 50 }, s);
    expect(wide.hits.map((h) => h.mint)).toEqual([JUP.mint]);
    const named = readOrder({ type: "price_above", mint: DAC, usd: 0.001 }, s);
    expect(named.hits.map((h) => h.mint)).toEqual([DAC]);
  });
});
