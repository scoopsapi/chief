// The summary's movers and its new and gone holdings leave out what the total leaves out: spam by name and holdings
// priced by a market with almost no money in it. A reviewer's case on Dec 8: a fake "USDC" up 200% gave "USDC rose 200%
// over the last day, adding $333.33 to this wallet." while the total left it out.
import { describe, expect, it } from "vitest";
import { WHY_VERSION } from "../src/core/whyFresh";
import { briefFacts, heldChanges, movers, templateLines, type BriefInput } from "../src/core/brief";
import { buildPortfolio, holdingRows, toStored, type StoredSnapshot } from "../src/core/portfolio";
import type { WalletSnapshot } from "../src/core/types";
import { addr, market, snapshot } from "./support/wallet";

const FAKE = addr("mint:fake-usdc-brief");
const DAC = "ByVao5RJdXiRYFv6tSiREyyHD56Wd63n4VmwCBDTezLj";
const TOK = addr("mint:tok-brief");

/** 1.5 SOL at $140 (+1%), 100 TOK at $1 (+5%), 500 of a fake "USDC" at $1 (+200%), 7.7M DacityCoin ($11,448, +900%). */
function wallet(): WalletSnapshot {
  const s = snapshot(
    [
      { label: "tok", mint: TOK, amount: 100_000_000n, decimals: 6 },
      { label: "fake", mint: FAKE, amount: 500_000_000n, decimals: 6 },
      { label: "dac", mint: DAC, amount: 7_700_000_000_000n, decimals: 6 },
    ],
    { markets: [market(TOK, "TOK", 1, 900_000), market(FAKE, "USDC", 1, 2_000_000), { ...market(DAC, "DacityCoin", 11_448 / 7_700_000, 2.48), coinListed: false }] },
  );
  s.solChange24hPct = 1;
  s.prices = {
    [TOK]: { priceUsd: 1, change24hPct: 5, marketCapUsd: null, volume24hUsd: null },
    [FAKE]: { priceUsd: 1, change24hPct: 200, marketCapUsd: null, volume24hUsd: null },
    [DAC]: { priceUsd: 11_448 / 7_700_000, change24hPct: 900, marketCapUsd: null, volume24hUsd: null },
  };
  return s;
}

const input = (s: WalletSnapshot, then: StoredSnapshot | null): BriefInput => ({ now: buildPortfolio(s), rows: holdingRows(s), then, since: then?.at ?? null, ordersTripped: [], cleanup: null, at: s.asOf, viewer: "other" });

describe("the summary leaves hidden tokens out", () => {
  it("the reviewer's case: no line about the fake USDC's 200% (nor DacityCoin's 900%), over the last day", () => {
    const s0 = wallet();
    const i = input(s0, null);
    expect(i.now.hidden!.map((h) => h.mint).sort()).toEqual([DAC, FAKE].sort());
    expect(movers(i).map((m) => m.symbol)).toEqual(["TOK"]);
    const lines = templateLines(i);
    expect(lines).not.toContain("USDC rose 200% over the last day, adding $333.33 to this wallet."); // the reviewer's line
    expect(lines.join(" ")).not.toMatch(/USDC|DacityCoin|333\.33/);
    // Dec 12: no line restates the total, and TOK has no reason found, so nothing real is left: no lines.
    expect(lines).toEqual([]);
    const tokWhy = { v: WHY_VERSION, mint: TOK, at: s0.asOf, windowMinutes: 1440, changePct: 5, verdict: "Big buys outweighed big sells.", also: [], checked: [], callIds: [] };
    expect(templateLines({ ...i, whys: { [TOK]: tokWhy } })).toEqual(["TOK rose 5.0% over the last day, adding $4.76 to this wallet. Big buys outweighed big sells."]);
    expect(briefFacts(i).facts.map((f) => String(f.value)).join(" ")).not.toMatch(/USDC|DacityCoin/);
  });

  it("since the last look: no line about a hidden token's price move", () => {
    const s = wallet();
    const then: StoredSnapshot = {
      at: "2026-12-03T01:00:00.000Z",
      valueUsd: 304,
      rows: [
        { mint: FAKE, symbol: "USDC", amount: 500, priceUsd: 0.33, valueUsd: 165 },
        { mint: DAC, symbol: "DacityCoin", amount: 7_700_000, priceUsd: 0.0001, valueUsd: 770 },
        { mint: TOK, symbol: "TOK", amount: 100, priceUsd: 0.94, valueUsd: 94 },
        { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", amount: 1.5, priceUsd: 140, valueUsd: 210 },
      ],
      hidden: [FAKE, DAC],
    };
    const i = input(s, then);
    expect(movers(i).map((m) => [m.symbol, m.basis])).toEqual([["TOK", "since"]]);
    expect(templateLines(i).join(" ")).not.toMatch(/USDC|DacityCoin/);
  });

  it("a hidden token that turned up since the last look is not 'new', and one that left is not 'gone'", () => {
    const s = wallet();
    const p = buildPortfolio(s);
    // The last look held only SOL and TOK, and a spam token since sold (stored before `hidden` existed).
    const spamGone = addr("mint:spam-gone");
    const then: StoredSnapshot = {
      at: "2026-12-03T01:00:00.000Z",
      valueUsd: 304,
      rows: [
        { mint: TOK, symbol: "TOK", amount: 100, priceUsd: 0.94, valueUsd: 94 },
        { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", amount: 1.5, priceUsd: 140, valueUsd: 210 },
        { mint: spamGone, symbol: "VISIT-SOLGIFT.COM", amount: 1, priceUsd: 50, valueUsd: 50 },
      ],
    };
    expect(heldChanges({ now: p, rows: holdingRows(s), then })).toEqual({ added: [], gone: [] });
    // A real token that turned up still is new.
    const real = addr("mint:real-new");
    const s2 = wallet();
    s2.accounts.push({ ...s2.accounts.find((a) => a.mint === TOK)!, mint: real, account: addr("acct:real-new") });
    s2.markets[real] = market(real, "REAL", 1, 900_000);
    expect(heldChanges({ now: buildPortfolio(s2), rows: holdingRows(s2), then })).toEqual({ added: ["REAL"], gone: [] });
    // And the stored snapshot made from this look lists what it left out.
    expect(toStored(p, holdingRows(s)).hidden!.sort()).toEqual([DAC, FAKE].sort());
  });
});
