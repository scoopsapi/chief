// P4: the all-time win rate counts only tokens the wallet bought and then sold. CoinGecko's profit and loss counts every
// dollar of selling a token that came in without a buy (an airdrop, a transfer) as profit, so a wallet that received
// tokens and sold them read "all 13 tokens came out ahead" on money it never put in. Stablecoins are left out too.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { boughtAndSold, enoughToRead, findPatterns, isStable, MIN_CLOSED_TOKENS, prepare, QUOTE_MINTS, SOLD_OVER_BOUGHT_SLACK, STABLE_MINTS, winRate, type PatternInput } from "../src/core/behavior";
import { parsePnl, WSOL_MINT, type PnlEntry } from "../src/core/cg";

const NOW = new Date("2026-12-12T09:00:00Z");
const tok = (s: string) => `${s}${"1".repeat(Math.max(0, 44 - s.length))}`.slice(0, 44);
const entry = (mint: string, realizedUsd: number, o: Partial<PnlEntry> = {}): PnlEntry => ({ mint, realizedUsd, unrealizedUsd: 0, avgBuyUsd: 1, avgSellUsd: 1, buys: 1, sells: 1, boughtUsd: 100, soldUsd: 100, ...o });
const input = (pnl: PnlEntry[], viewer: "owner" | "other" = "owner"): PatternInput => ({
  prepared: prepare([], { complete: true, from: new Date("2026-11-12T00:00:00Z"), now: NOW }),
  pnl,
  prices: {},
  symbols: {},
  calls: { pnl: "cg-1", trades: [], prices: [] },
  sol: null,
  viewer,
});

describe("parsePnl keeps the token amounts the win rate needs", () => {
  it("total_buy_token_amount and total_sell_token_amount, as numbers (null when absent)", () => {
    const p = parsePnl({
      data: {
        attributes: {
          total_tokens: 2,
          token_stats: [
            { address: "A", network: "solana", realized_pnl_usd: "5", total_buy_count: 1, total_sell_count: 1, total_buy_usd: "10", total_sell_usd: "15", total_buy_token_amount: "1000.5", total_sell_token_amount: "900" },
            { address: "B", network: "solana", realized_pnl_usd: "5", total_buy_count: 0, total_sell_count: 1 },
          ],
        },
      },
    });
    expect(p.tokens[0]).toMatchObject({ boughtAmount: 1000.5, soldAmount: 900 });
    expect(p.tokens[1]).toMatchObject({ boughtAmount: null, soldAmount: null });
  });

  it("the recorded answer carries both amounts for every token", () => {
    const p = parsePnl(JSON.parse(readFileSync(new URL("./fixtures/wallet-pnl.json", import.meta.url), "utf8")));
    expect(p.tokens.length).toBeGreaterThan(0);
    expect(p.tokens.every((t) => typeof t.boughtAmount === "number" && typeof t.soldAmount === "number")).toBe(true);
  });
});

describe("which tokens the win rate counts (boughtAndSold)", () => {
  it("a token sold with nothing bought is not counted: no buys, or $0 bought", () => {
    expect(boughtAndSold([entry(tok("a"), 500, { buys: 0, boughtUsd: 0 })])).toEqual([]);
    expect(boughtAndSold([entry(tok("a"), 500, { buys: 0, boughtUsd: null })])).toEqual([]);
    expect(boughtAndSold([entry(tok("a"), 500, { buys: 2, boughtUsd: 0 })])).toEqual([]);
    // Bought, with no dollar figure from CoinGecko: the buy count says it was bought.
    expect(boughtAndSold([entry(tok("a"), 500, { buys: 2, boughtUsd: null })])).toHaveLength(1);
  });

  it("sold more than was bought: counted up to the slack, left out past it (both amounts known)", () => {
    const at = (sold: number) => boughtAndSold([entry(tok("a"), 50, { boughtAmount: 1000, soldAmount: sold })]).length;
    expect(at(1000)).toBe(1);
    expect(at(1000 * (1 + SOLD_OVER_BOUGHT_SLACK))).toBe(1);
    expect(at(1000 * (1 + SOLD_OVER_BOUGHT_SLACK) + 1)).toBe(0);
    expect(boughtAndSold([entry(tok("a"), 50, { boughtAmount: 0, soldAmount: 5 })])).toHaveLength(0);
    // One amount unknown: judged on the buys alone.
    expect(boughtAndSold([entry(tok("a"), 50, { boughtAmount: null, soldAmount: 5000 })])).toHaveLength(1);
  });

  it("SOL and the stablecoins are never counted, by mint or by a stablecoin's symbol", () => {
    expect(boughtAndSold([...QUOTE_MINTS].map((m) => entry(m, 300)))).toEqual([]);
    expect(boughtAndSold([...STABLE_MINTS].map((m) => entry(m, 300)))).toEqual([]);
    expect(boughtAndSold([entry(tok("x"), 300, { symbol: "usde" })])).toEqual([]);
    expect(isStable({ mint: tok("x"), symbol: "hyUSD" })).toBe(true);
    expect(isStable({ mint: tok("x"), symbol: "BONK" })).toBe(false);
  });

  it("no sale, or a result under $1: not counted (as before)", () => {
    expect(boughtAndSold([entry(tok("a"), 50, { sells: 0 }), entry(tok("b"), 0.99), entry(tok("c"), null as unknown as number)])).toEqual([]);
    expect(boughtAndSold([entry(tok("a"), -1)])).toHaveLength(1);
  });

  it("received tokens no longer make a wallet 'enough to read'", () => {
    const prepared = prepare([], { complete: true, from: new Date("2026-11-12T00:00:00Z"), now: NOW });
    const received = Array.from({ length: MIN_CLOSED_TOKENS }, (_, i) => entry(tok(`r${i}`), 100, { buys: 0, boughtUsd: 0 }));
    expect(enoughToRead(prepared, received)).toBe(false);
    expect(enoughToRead(prepared, received.map((e) => ({ ...e, buys: 1, boughtUsd: 50 })))).toBe(true);
  });
});

describe("the wallet that read 'all 13 tokens came out ahead, +$22,998' (Dec 12 evaluation)", () => {
  const rec = JSON.parse(readFileSync(new URL("./fixtures/winrate-received.json", import.meta.url), "utf8")) as {
    line: string;
    tokens: { mint: string; symbol: string; realizedUsd: number; boughtUsd: number; soldUsd: number }[];
  };
  // The record, as CoinGecko's entries: a token with $0 bought has no buys.
  const recorded: PnlEntry[] = rec.tokens.map((t) => entry(t.mint, t.realizedUsd, { symbol: t.symbol, boughtUsd: t.boughtUsd, soldUsd: t.soldUsd, buys: t.boughtUsd > 0 ? 1 : 0 }));
  const rest = Math.round((22998.1 - rec.tokens.filter((t) => t.mint !== WSOL_MINT).reduce((s, t) => s + t.realizedUsd, 0)) * 100) / 100;
  // The two tokens it bought and sold that the record does not name: their results add up to the rest.
  const pnl = [...recorded, entry(tok("bought1"), Math.round(rest * 60) / 100, { boughtUsd: 900 }), entry(tok("bought2"), rest - Math.round(rest * 60) / 100, { boughtUsd: 700 })];

  it("the old rule reproduces the live line: 13 tokens, all ahead, +$22,998.10", () => {
    const old = pnl.filter((t) => !QUOTE_MINTS.has(t.mint) && t.sells > 0 && t.realizedUsd !== null && Math.abs(t.realizedUsd) >= 1);
    expect(old).toHaveLength(13);
    expect(old.every((t) => (t.realizedUsd as number) > 0)).toBe(true);
    expect(old.reduce((s, t) => s + (t.realizedUsd as number), 0)).toBeCloseTo(22998.1, 2);
    expect(rec.line).toBe("All time, all 13 tokens this wallet sold came out ahead, for a net +$22,998.10 ($1,769.08 average win).");
  });

  it("11 of the 13 were sold with $0 bought: $20,366 of the +$22,998", () => {
    const received = recorded.filter((t) => t.mint !== WSOL_MINT && t.buys === 0);
    expect(received).toHaveLength(11);
    expect(Math.round(received.reduce((s, t) => s + (t.realizedUsd as number), 0))).toBe(20367);
  });

  it("now: only the 2 tokens it bought count, too few for an all-time line, so no line at all", () => {
    expect(boughtAndSold(pnl).map((t) => t.mint)).toEqual([tok("bought1"), tok("bought2")]);
    expect(winRate(input(pnl, "other"))).toBeNull();
    expect(findPatterns(input(pnl, "other"), NOW.toISOString()).map((n) => n.finding.id)).not.toContain("win_rate");
  });
});

describe("the new win-rate lines, both voices", () => {
  const five = [entry(tok("w1"), 50), entry(tok("w2"), 30), entry(tok("w3"), 40), entry(tok("l1"), -10), entry(tok("l2"), -12)];
  it("say 'bought and sold'", () => {
    const own = findPatterns(input(five), NOW.toISOString())[0].finding.line;
    const other = findPatterns(input(five, "other"), NOW.toISOString())[0].finding.line;
    expect(own).toBe("All time, you came out ahead on 3 of the 5 tokens you bought and sold, for a net +$98.00 ($40.00 average win, $11.00 average loss).");
    expect(other).toBe("All time, this wallet came out ahead on 3 of the 5 tokens it bought and sold, for a net +$98.00 ($40.00 average win, $11.00 average loss).");
  });
  it("a received token beside them changes nothing", () => {
    const withGift = [...five, entry(tok("gift"), 20000, { buys: 0, boughtUsd: 0 })];
    expect(findPatterns(input(withGift), NOW.toISOString())[0].finding.line).toBe(findPatterns(input(five), NOW.toISOString())[0].finding.line);
  });
});
