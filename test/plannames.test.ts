// A plan's token names on the page (src/web/ui/danger/tokenNames.ts) and the market panel's pick for a rule read from
// words (Rules.tsx pickOf).
import { describe, expect, it } from "vitest";
import { symbolOr, tokenNames } from "../src/web/ui/danger/tokenNames";
import { pickOf } from "../src/web/ui/danger/Rules";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const RAY = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
const NONAME = "NoNameMint111111111111111111111111111111111";

describe("a plan's token names", () => {
  it("names a token the plan may buy from the desk's kept names, though the plan holds none of it", () => {
    const names = tokenNames({ buyTokens: [{ mint: JUP, symbol: "JUP", name: "Jupiter" }, { mint: RAY, symbol: "RAY", name: "Raydium" }, { mint: NONAME, symbol: null, name: null }], vaultBalances: [] });
    expect(names(JUP)).toEqual({ symbol: "JUP", name: "Jupiter" });
    expect(symbolOr(names, RAY)).toBe("RAY");
    // A token CoinGecko has no name for stays unnamed: the page then says "No name found" or shows its address.
    expect(names(NONAME)).toBeNull();
    expect(symbolOr(names, NONAME)).toBe("NoNa…1111");
  });

  it("falls back to what the account holds or held: balances, positions, then the journal", () => {
    const names = tokenNames({
      buyTokens: [{ mint: JUP, symbol: null, name: null }],
      vaultBalances: [{ mint: JUP, symbol: "JUP", decimals: 6, amountRaw: "0", usd: 0 }],
      positions: [],
      journal: [{ ticketId: "t", tradeSeq: 1, action: "BUY", side: "buy", state: "landed", at: "2026-12-06T00:00:00Z", mint: RAY, symbol: "RAY", usd: 5, signature: null, why: null }],
    });
    expect(names(JUP)?.symbol).toBe("JUP");
    expect(names(RAY)?.symbol).toBe("RAY");
  });
});

describe("the market panel's pick for a rule read from words", () => {
  it("is the rule's one token, its price trigger, and buy or sell", () => {
    expect(pickOf({ scope: { kind: "token", mint: JUP, symbol: "JUP" }, trigger: { kind: "price_above", usd: 0.25 }, action: { kind: "sell", sharePct: 50 } })).toEqual({ mint: JUP, symbol: "JUP", triggerUsd: 0.25, side: "sell", kind: "price_above" });
    expect(pickOf({ scope: { kind: "token", mint: RAY, symbol: null }, trigger: { kind: "weekly", weekday: 1, hourUtc: 9 }, action: { kind: "buy", usd: 5 } })).toMatchObject({ mint: RAY, triggerUsd: null, side: "buy" });
    expect(pickOf({ scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 } }).mint).toBeNull();
  });
});
