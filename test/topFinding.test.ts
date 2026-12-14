// The wallet's strongest findings (core/topFinding.ts): every rule, every threshold edge, the order, both voices.
import { describe, expect, it } from "vitest";
import { WHY_VERSION } from "../src/core/whyFresh";
import type { Evidence } from "../src/core/verdict";
import { tradingIsCurrent, TRADING_VERSION } from "../src/core/tradingFresh";
import {
  CAUGHT_WITHIN_MS,
  FALLERS_MIN_USD,
  HOUSEKEEPING_MIN_SOL,
  LEFT_OUT_MIN_USD,
  money,
  PAID_MIN_USD,
  signedPct,
  topFindings,
  whyHasCauseHere,
  type FindingInput,
} from "../src/core/topFinding";
import type { CaughtItem, Fact, HoldingRow, HoldingWhy, Portfolio, TradingAnalysis, TradingFinding } from "../src/core/types";

const AT = "2026-12-12T09:00:00.000Z";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const mint = (s: string) => `${s}${"9".repeat(44)}`.slice(0, 44);

type RowOpt = Partial<HoldingRow> & { paid?: number };
/** A holding worth `value`, priced at $1 (so amount = value); `paid` sets its average buy price from what it cost. */
function row(symbol: string, value: number, o: RowOpt = {}): HoldingRow {
  const m = symbol === "SOL" ? WSOL : symbol === "USDC" ? USDC : mint(symbol);
  const amount = o.amount ?? value;
  const price = value / amount;
  const avg = o.paid !== undefined ? o.paid / amount : null;
  return { mint: m, symbol, name: null, amount, priceUsd: price, valueUsd: value, change24hPct: 0, avgBuyUsd: avg, vsBuyPct: avg ? (price / avg - 1) * 100 : null, ...(symbol === "SOL" ? { native: true } : {}), ...o };
}
const SOL = (value: number, o: RowOpt = {}) => row("SOL", value, { priceUsd: 100, amount: value / 100, ...o });

function input(rows: HoldingRow[], o: Partial<FindingInput> & { hidden?: HoldingRow[] } = {}): FindingInput {
  const hidden = o.hidden ?? [];
  const total = rows.reduce((s, r) => s + (r.valueUsd ?? 0), 0);
  const portfolio: Portfolio = { asOf: AT, valueUsd: rows.length ? total : null, change24hPct: 0, holdings: rows, more: { count: 0, valueUsd: 0 }, unpriced: 0, hidden, callIds: ["hel-1", "cg-1"] };
  return {
    at: AT,
    viewer: "other",
    portfolio,
    rows: [...rows, ...hidden],
    callIds: { pnl: "cg-pnl", markets: Object.fromEntries([...rows, ...hidden].map((r) => [r.mint, "cg-mkt"])), prices: ["cg-price"], accounts: ["hel-1"], solUsd: "cg-sol" },
    // Every holding with a buy price was wholly bought, unless a test says otherwise.
    bought: Object.fromEntries(rows.filter((r) => r.avgBuyUsd !== null).map((r) => [r.mint, { boughtAmount: r.amount, soldAmount: 0, sells: 0 }])),
    ...o,
  };
}
const kinds = (i: FindingInput) => topFindings(i).map((f) => f.kind);
const first = (i: FindingInput) => topFindings(i)[0];

const EVIDENCE: Evidence = {
  movePct: 0,
  windowMinutes: 1440,
  moveCallIds: [],
  topSeller: null,
  topBuyer: null,
  bigSellsUsd: null,
  bigBuysUsd: null,
  windowVolumeUsd: null,
  tradeCallIds: [],
  sector: null,
  liquidityRemovedPct: null,
  liquidityCallIds: [],
  news48h: 0,
  newsCallIds: [],
  holdersChange24hPct: null,
  holderCallIds: [],
};
/** A why for a holding's move: with a real cause (liquidity pulled) or none ("no clear cause"). */
function why(r: HoldingRow, cause: boolean, o: Partial<HoldingWhy> = {}): HoldingWhy {
  const pct = r.change24hPct ?? 0;
  return {
    v: WHY_VERSION,
    mint: r.mint,
    symbol: r.symbol ?? undefined,
    at: "2026-12-12T08:30:00.000Z",
    windowMinutes: 1440,
    changePct: pct,
    verdict: cause ? "Money was pulled out of its market: about 60% of the money in its main trading pool was removed in 24 hours" : "No clear cause found in what CoinGecko shows.",
    also: [],
    checked: [],
    callIds: ["cg-why"],
    basis: { evidence: { ...EVIDENCE, liquidityRemovedPct: cause ? 60 : null }, sol: 0.5, isSol: r.native === true, answer: cause ? "liquidity_pulled" : "no_clear_cause" },
    ...o,
  };
}

const fact = (label: string, value: number | string, unit: Fact["unit"], display: string): Fact => ({ id: "t1", label, value, unit, display, callIds: ["cg-trades"], asOf: AT, ours: true });
function readingWith(findings: TradingFinding[], o: Partial<TradingAnalysis> = {}): TradingAnalysis {
  return { v: TRADING_VERSION, at: AT, status: "ok", window: { from: "2026-11-12", to: AT, days: 30, complete: true }, trades: 100, tradesPerDay: 3, sol: null, findings, wording: "template", calls: [], ...o };
}
const fallers = (put: number, worth: number): TradingFinding => ({
  id: "added_to_fallers",
  line: "x",
  facts: [fact("a", 3, "count", "3 tokens"), fact("b", 40, "pct", "40%"), fact("what those added buys came to", put, "usd", `$${put}`), fact("d", -50, "pct", "−50%"), fact("what you bought in those adds is worth", worth, "usd", `$${worth}`)],
});
const rebuyF = (again: number, losing: number, back?: number): TradingFinding => ({
  id: "rebuy_after_loss",
  line: "x",
  facts: [fact("losing sales followed by a buy", again, "count", String(again)), fact("losing sales", losing, "count", `${losing} losing sales`), fact("hours", 24, "text", "24 hours"), ...(back ? [fact("what went back in", back, "usd", `$${back}`)] : [])],
});
const holdF = (lost: number): TradingFinding => ({
  id: "hold_losers",
  line: "x",
  facts: [fact("loss hold", 54_000_000, "text", "15 hours"), fact("win hold", 11_880_000, "text", "3.3 hours"), fact("losing sales", 12, "count", "12 losing sales"), fact("winning", 9, "count", "9 winning sales"), fact("drop", 30, "pct", "30%"), fact("lost", lost, "usd", `$${lost}`)],
});

// ------------------------------------------------------------------------------------------- formats

describe("figures as printed", () => {
  it("money: whole dollars from $10, cents below; percents: whole from 10%, a decimal below, a real minus sign", () => {
    expect([money(152938.4), money(958.5), money(4.06), money(0.004), money(-429)]).toEqual(["$152,938", "$959", "$4.06", "under $0.01", "$429"]);
    expect([signedPct(324.4), signedPct(-75.2), signedPct(6.12), signedPct(0)]).toEqual(["+324%", "−75%", "+6.1%", "0.0%"]);
    // A fall short of all of it never reads as 100%.
    expect([signedPct(-99.5), signedPct(-99.96), signedPct(-100), signedPct(-99.4), signedPct(99.7), signedPct(150.2)]).toEqual(["−99.5%", "−99.9%", "−100%", "−99%", "+99.7%", "+150%"]);
  });
});

// ------------------------------------------------------------------------------------------- rule 1

describe("rule 1: what is real", () => {
  const dacity = row("DacityCoin", 11448, { reserveUsd: 2.48, coinListed: false });
  it("a holding left out of the total: named with its pools' money, both voices", () => {
    const i = input([SOL(500)], { hidden: [dacity] });
    expect(first(i).line).toBe("Chief left out $11,448 of DacityCoin from this wallet's total: its trading pools hold about $2 in all, far less than it is shown at.");
    expect(first({ ...i, viewer: "owner" }).line).toBe("Chief left out $11,448 of DacityCoin from your total: its trading pools hold about $2 in all, far less than it is shown at.");
    expect(first(i)).toMatchObject({ kind: "not_counted", rule: 1, mint: dacity.mint });
  });
  it("threshold: $100 left out, or 10% of the total from $10", () => {
    const at = (v: number, total: number) => kinds(input([SOL(total)], { hidden: [row("Z", v, { reserveUsd: 0.01, coinListed: false })] })).includes("not_counted");
    expect(at(LEFT_OUT_MIN_USD, 100_000)).toBe(true);
    expect(at(99.99, 100_000)).toBe(false);
    expect(at(10, 100)).toBe(true); // 10% of $100
    expect(at(9.99, 50)).toBe(false); // over 10% but under $10
    expect(at(10, 101)).toBe(false); // under 10% and under $100
  });
  it("a fall short of all of it is never '100%' in a move's line", () => {
    const p = row("P", 5, { change24hPct: -99.5 });
    expect(first(input([SOL(20), p], { whys: { [p.mint]: why(p, true) } })).line).toMatch(/^P fell 99\.5% over the last day, costing this wallet \$995\. /);
  });
  it("several left out: 'most of it' only when the largest is more than half, else 'the largest'", () => {
    const three = input([SOL(5000)], { hidden: [row("A", 300, { reserveUsd: 2, coinListed: false }), row("B", 200, { reserveUsd: 1.5, coinListed: false }), row("C", 150, { reserveUsd: 3, coinListed: false })] });
    expect(first(three).line).toBe("Chief left out $650 in 3 tokens from this wallet's total, the largest A ($300): its trading pools hold about $2 in all, far less than it is shown at.");
  });
  it("pools under $1, and several tokens left out: the same words", () => {
    expect(first(input([SOL(500)], { hidden: [row("Z", 1667, { reserveUsd: 0.4, coinListed: false })] })).line).toBe("Chief left out $1,667 of Z from this wallet's total: its trading pools hold less than $1 in all, far less than it is shown at.");
    const two = input([SOL(500)], { hidden: [dacity, row("Q", 200, { reserveUsd: 1.2, coinListed: false })] });
    expect(first(two).line).toBe("Chief left out $11,648 in 2 tokens from this wallet's total, most of it DacityCoin ($11,448): its trading pools hold about $2 in all, far less than it is shown at.");
    for (const f of topFindings(two)) for (const fig of f.figures) expect(f.line).toContain(fig.display);
  });
  it("spam goes by its short address, never its name; several are summed", () => {
    const fake = row("USDC", 300, { mint: mint("fakeusdc"), reserveUsd: 50000 });
    const i = input([SOL(1000)], { hidden: [fake, row("Z", 40, { reserveUsd: 0.5, coinListed: false })] });
    expect(first(i).line).toBe(`Chief left out $340 in 2 tokens from this wallet's total, most of it a token (${fake.mint.slice(0, 4)}…${fake.mint.slice(-4)}) ($300): it copies the USDC ticker on another mint, so it is likely spam.`);
  });
  it("a thin market still counted: ≥$50, ≥10% of the wallet, worth over 20% of all its pools", () => {
    const stonks = row("STONKS", 958, { reserveUsd: 2163, change24hPct: 0 });
    const i = input([SOL(3073), stonks]);
    expect(first(i).line).toBe("STONKS is 24% of this wallet ($958), but all its trading pools (where it's bought and sold) together hold only $2,163: selling it would move its price a lot.");
    const edge = (value: number, rest: number, reserve: number) => kinds(input([SOL(rest), row("T", value, { reserveUsd: reserve })])).includes("thin_market");
    expect(edge(50, 450, 249)).toBe(true);
    expect(edge(49.99, 450, 100)).toBe(false); // under $50
    expect(edge(100, 901, 100)).toBe(false); // under 10% of the wallet
    expect(edge(100, 100, 500)).toBe(false); // exactly 20% of its pools: not over
    expect(edge(100, 100, 499)).toBe(true);
  });
  it("never a thin market: SOL, a stablecoin, a tokenized stock, or a pool size unknown", () => {
    const stock = row("CRCLx", 1000, { reserveUsd: 10 });
    expect(kinds(input([stock], { rwa: { [stock.mint]: { mint: stock.mint, rwaId: "circle", name: "Circle", issuer: "xStocks", otherIssuers: [], priceUsd: 1, referenceUsd: 1, callIds: [] } } }))).not.toContain("thin_market");
    expect(kinds(input([row("USDC", 1000, { reserveUsd: 10 })]))).not.toContain("thin_market");
    expect(kinds(input([SOL(100), row("T", 900)]))).not.toContain("thin_market");
  });
  it("rule 1 comes before any amount of money, and skips 2a for the same token", () => {
    const stonks = row("STONKS", 958, { reserveUsd: 2163, paid: 46 }); // +1,968% since bought, on a $2,163 pool
    const i = input([SOL(3073), stonks]);
    expect(kinds(i)).toEqual(["thin_market"]);
  });
});

// ------------------------------------------------------------------------------------------- rule 2

describe("rule 2a: paid against now", () => {
  it("every held token with a buy price: both voices, and one token in its own words", () => {
    const i = input([SOL(36), row("WEN", 34650, { paid: 140000 }), row("PUMP", 3482, { paid: 12938 })]);
    expect(first(i).line).toBe("This wallet paid about $152,938 for the tokens it holds now, at its average buy prices. They are worth $38,132 (−75%).");
    expect(first({ ...i, viewer: "owner" }).line).toBe("You paid about $152,938 for the tokens you hold now, at your average buy prices. They are worth $38,132 (−75%).");
    const one = input([row("CRCLx", 11289, { paid: 15350 })]);
    expect(first(one).line).toBe("This wallet paid about $15,350 for its CRCLx, at its average buy price. It is worth $11,289 now (−26%).");
    expect(first({ ...one, viewer: "owner" }).line).toBe("You paid about $15,350 for your CRCLx, at your average buy price. It is worth $11,289 now (−26%).");
  });
  it("says how many when some held tokens have no buy price (what it bought and still holds, of 2 tokens)", () => {
    const i = input([row("A", 500, { paid: 1000 }), row("B", 500, { paid: 1000 }), row("C", 300)]);
    expect(first(i).line).toBe("This wallet paid about $2,000 for what it bought and still holds of 2 tokens, at its average buy prices. That is worth $1,000 now (−50%).");
  });
  it("threshold: $100 and 10% apart; else one holding ≥$100 worth, ≥15% and ≥$50 from its buy price", () => {
    const fires = (rows: HoldingRow[]) => kinds(input(rows)).includes("paid_vs_now");
    expect(fires([row("A", 1000, { paid: 1000 + PAID_MIN_USD })])).toBe(false); // $100 apart but under 10%
    expect(fires([row("A", 900, { paid: 1000 })])).toBe(true); // $100 and 10%
    expect(fires([row("A", 90, { paid: 100 })])).toBe(false); // 10% but $10
    // The total is under the bar, one holding is over its own: that one.
    const mixed = input([row("A", 400, { paid: 300 }), row("B", 200, { paid: 300 })]); // +$100 and −$100: net $0
    expect(first(mixed)).toMatchObject({ kind: "paid_vs_now", mint: mint("A") });
    expect(fires([row("A", 99, { paid: 200 }), row("B", 5000, { paid: 4900 })])).toBe(false); // the one is worth under $100
    expect(fires([row("A", 114, { paid: 100 }), row("B", 500, { paid: 500 })])).toBe(false); // 14%
    expect(fires([row("A", 140, { paid: 100 }), row("B", 2000, { paid: 2000 })])).toBe(false); // 40% but $40
  });
  it("only the part bought and still held is priced: crcl-4's CRCLx (Dec 12 record), both voices", () => {
    // Bought $16,300.18 and sold $10,053.07 at an average buy price of $61.3666, realized −$168.30: 265.62 bought, 166.56
    // sold, so 99.06 of the 250.15 held were bought. Price now $45.13 (26.46% under the average buy price).
    const ab = 61.36659612117742;
    const price = ab * (1 - 0.2646);
    const crcl = row("CRCLx", 11288.92, { amount: 11288.92 / price, avgBuyUsd: ab });
    const bought = { [crcl.mint]: { boughtAmount: 16300.180074701937 / ab, soldAmount: (10053.072709534277 + 168.29739640943083) / ab, sells: 3 } };
    const i = input([crcl], { bought });
    expect(first(i).line).toBe("This wallet paid about $6,079 for the 99 CRCLx it bought and still holds, at its average buy price. They are worth $4,470 now (−26%).");
    expect(first({ ...i, viewer: "owner" }).line).toBe("You paid about $6,079 for the 99 CRCLx you bought and still hold, at your average buy price. They are worth $4,470 now (−26%).");
    // Against CoinGecko's own unrealized result for it (−$1,603): the same $1,609 loss, give or take prices since.
    expect(first(i).usd).toBeCloseTo(1609, -1);
  });
  it("tokens received, never bought (wif-2's HYPE: as much sold as bought, 764 held): no finding from them", () => {
    const ab = 60.32486353848086;
    const hype = row("HYPE", 45886.58, { amount: 45886.58 / (ab * (1 - 0.0051)), avgBuyUsd: ab });
    const bought = { [hype.mint]: { boughtAmount: 125270.51043948697 / ab, soldAmount: (305037.6081264697 - 179767.09768698274) / ab, sells: 40 } };
    expect(kinds(input([hype], { bought }))).not.toContain("paid_vs_now");
  });
  it("a bought part unknown: left out; sold unknown counts as none only when nothing was ever sold", () => {
    const a = row("A", 500, { paid: 1000 });
    expect(kinds(input([a], { bought: {} }))).not.toContain("paid_vs_now");
    expect(kinds(input([a], { bought: { [a.mint]: { boughtAmount: null, soldAmount: 0, sells: 0 } } }))).not.toContain("paid_vs_now");
    expect(kinds(input([a], { bought: { [a.mint]: { boughtAmount: 500, soldAmount: null, sells: 2 } } }))).not.toContain("paid_vs_now");
    expect(kinds(input([a], { bought: { [a.mint]: { boughtAmount: 500, soldAmount: null, sells: 0 } } }))).toContain("paid_vs_now");
  });
  it("several tokens, some only partly bought: what it bought and still holds, of how many", () => {
    const a = row("A", 600, { paid: 1200 });
    const b = row("B", 400, { paid: 800 });
    const i = input([a, b], { bought: { [a.mint]: { boughtAmount: 600, soldAmount: 0, sells: 0 }, [b.mint]: { boughtAmount: 300, soldAmount: 100, sells: 1 } } });
    expect(first(i).line).toBe("This wallet paid about $1,600 for what it bought and still holds of 2 tokens, at its average buy prices. That is worth $800 now (−50%).");
    expect(first({ ...i, viewer: "owner" }).line).toBe("You paid about $1,600 for what you bought and still hold of 2 tokens, at your average buy prices. That is worth $800 now (−50%).");
  });
  it("never SOL, a stablecoin, or a token left out", () => {
    expect(kinds(input([SOL(1000, { avgBuyUsd: 300 }), row("USDC", 1000, { paid: 2000 })]))).not.toContain("paid_vs_now");
  });
});

describe("rule 2b: a move with a real cause", () => {
  it("the day's move in dollars, then the cause, both voices", () => {
    const punch = row("Punch", 916, { change24hPct: 324 });
    const i = input([SOL(4), punch], { whys: { [punch.mint]: why(punch, true) } });
    expect(first(i).line).toBe("Punch rose 324% over the last day, adding $700 to this wallet. Money was pulled out of its market: about 60% of the money in its main trading pool was removed in 24 hours.");
    expect(first({ ...i, viewer: "owner" }).line).toBe("Punch rose 324% over the last day, adding $700 to your wallet. Money was pulled out of its market: about 60% of the money in its main trading pool was removed in 24 hours.");
    const scat = row("SCAT", 211, { change24hPct: -67 });
    expect(first(input([SOL(1311), scat], { whys: { [scat.mint]: why(scat, true) } })).line).toMatch(/^SCAT fell 67% over the last day, costing this wallet \$428\. /);
  });
  it("no cause, an old why, or a why made under older rules: nothing", () => {
    const p = row("P", 916, { change24hPct: 324 });
    expect(kinds(input([p], { whys: { [p.mint]: why(p, false) } }))).not.toContain("move_cause");
    expect(kinds(input([p], { whys: { [p.mint]: why(p, true, { v: WHY_VERSION - 1 }) } }))).not.toContain("move_cause");
    expect(kinds(input([p], { whys: { [p.mint]: why(p, true, { at: "2026-12-11T08:00:00.000Z" }) } }))).not.toContain("move_cause");
  });
  it("threshold: at least $50 and 5% of the wallet", () => {
    const at = (moveUsd: number, rest: number) => {
      const r = row("M", 2 * moveUsd, { change24hPct: 100 }); // doubled: the move is half its value
      return kinds(input([SOL(rest), r], { whys: { [r.mint]: why(r, true) } })).includes("move_cause");
    };
    expect(at(50, 0)).toBe(true);
    expect(at(49.9, 0)).toBe(false);
    expect(at(60, 1100)).toBe(false); // $60 of $1,220 is 4.9%
    expect(at(65, 1100)).toBe(true); // $65 of $1,230 is 5.3%
  });
  it("the cause test can come from the why rules", () => {
    const p = row("P", 916, { change24hPct: 324 });
    expect(kinds(input([p], { whys: { [p.mint]: why(p, false) }, hasCause: () => true }))).toContain("move_cause");
  });
});

describe("whyHasCauseHere: the stand-in cause test", () => {
  const r = row("P", 100, { change24hPct: 20 });
  it("a case-file cause, or a comparison with a bigger price: yes; filler: no", () => {
    expect(whyHasCauseHere(why(r, true))).toBe(true);
    expect(whyHasCauseHere(why(r, false))).toBe(false);
    for (const answer of ["small", "market", "sol_market", "in_the_news", "no_clear_cause", "news_recent", "moved_alone"]) {
      expect(whyHasCauseHere(why(r, false, { basis: { ...why(r, false).basis!, answer } }))).toBe(false);
    }
    // A comparison with the stock or coin it stands for names something, as in the why rules' own test.
    for (const answer of ["same", "apart", "beyond", "unmoved"]) expect(whyHasCauseHere(why(r, false, { basis: { ...why(r, false).basis!, answer } }))).toBe(true);
    expect(whyHasCauseHere(why(r, true, { basis: undefined }))).toBe(false);
  });
});

describe("rule 2b: a sharp move the watcher caught", () => {
  const caught = (o: Partial<Extract<CaughtItem, { kind: "move" }>> = {}): CaughtItem => ({ kind: "move", at: "2026-12-12T07:00:00.000Z", runId: "run-1", mint: mint("BONK"), symbol: "BONK", changePct: 14.2, windowMinutes: 15, usd: 80, why: "big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes", cause: true, ...o });
  it("worded with its move, its speed, its dollars and its cause", () => {
    const i = input([SOL(500), row("BONK", 700)], { caught: [caught()] });
    expect(first(i).line).toBe("Chief caught BONK rising 14% in 15 minutes, adding $80 to this wallet. Big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes.");
  });
  it("only within a day, with a cause, and big enough", () => {
    const has = (c: CaughtItem) => kinds(input([SOL(500), row("BONK", 700)], { caught: [c] })).includes("caught_move");
    expect(has(caught({ at: new Date(Date.parse(AT) - CAUGHT_WITHIN_MS - 1).toISOString() }))).toBe(false);
    expect(has(caught({ cause: false }))).toBe(false);
    expect(has(caught({ usd: 49 }))).toBe(false);
    expect(has(caught({ usd: null }))).toBe(false);
  });
});

describe("rule 2c: added to fallers", () => {
  it("what went in against what it is worth now, over the window read", () => {
    const i = input([SOL(518)], { trading: readingWith([fallers(4599, 1366)]) });
    expect(first(i).line).toBe("In the last 30 days this wallet put $4,599 into tokens after they had dropped well below its earlier buy. At today's prices those buys would be worth $1,366.");
    expect(first({ ...i, viewer: "owner" }).line).toBe("In the last 30 days you put $4,599 into tokens after they had dropped well below your earlier buy. At today's prices those buys would be worth $1,366.");
    const partial = input([SOL(518)], { trading: readingWith([fallers(4599, 1366)], { window: { from: "x", to: AT, days: 11.6, complete: false } }) });
    expect(first(partial).line).toMatch(/^In the last 12 days /);
  });
  it("threshold: at least $100 lost on them; a reading under older rules or not read: nothing", () => {
    expect(kinds(input([SOL(10)], { trading: readingWith([fallers(1100, 1000)]) }))).toContain("added_to_fallers");
    expect(kinds(input([SOL(10)], { trading: readingWith([fallers(1000 + FALLERS_MIN_USD - 1, 1000)]) }))).not.toContain("added_to_fallers");
    expect(tradingIsCurrent({ v: TRADING_VERSION - 1 })).toBe(false);
    expect(kinds(input([SOL(10)], { trading: readingWith([fallers(5000, 100)], { v: TRADING_VERSION - 1 }) }))).not.toContain("added_to_fallers");
    expect(kinds(input([SOL(10)], { trading: readingWith([fallers(5000, 100)], { status: "bot" }) }))).not.toContain("added_to_fallers");
  });
  it("rule 2 is the largest in dollars of 2a, 2b and 2c", () => {
    const p = row("P", 916, { change24hPct: 324, paid: 800 }); // +$116 since bought; +$700 today
    const i = input([SOL(4), p], { whys: { [p.mint]: why(p, true) }, trading: readingWith([fallers(4599, 1366)]) });
    expect(kinds(i).slice(0, 2)).toEqual(["added_to_fallers", "move_cause"]);
  });
});

// ------------------------------------------------------------------------------------------- rules 3 to 6

describe("rule 3: other habits", () => {
  it("bought back after at least a quarter of losing sales", () => {
    const i = input([SOL(331)], { trading: readingWith([rebuyF(32, 37, 3669)]) });
    expect(first(i).line).toBe("In the last 30 days this wallet bought the same token again within a day after 32 of its 37 losing sales, putting $3,669 back in.");
    expect(kinds(input([SOL(331)], { trading: readingWith([rebuyF(25, 100)]) }))).toContain("rebuy_after_loss");
    expect(kinds(input([SOL(331)], { trading: readingWith([rebuyF(24, 100)]) }))).not.toContain("rebuy_after_loss");
  });
  it("held losers longer, with what those sales lost", () => {
    const i = input([SOL(331)], { trading: readingWith([holdF(146)]), viewer: "owner" });
    expect(first(i).line).toBe("In the last 30 days you typically held a losing token 15 hours before selling it, and a winner 3.3 hours. Those 12 losing sales lost $146.");
  });
  it("the one with more dollars first", () => {
    expect(kinds(input([SOL(331)], { trading: readingWith([rebuyF(32, 37, 100), holdF(4935)]) }))).toEqual(["hold_losers", "rebuy_after_loss"]);
  });
});

describe("rule 4: one token is most of the wallet", () => {
  it("at least half, not SOL or a stablecoin; all of it said plainly", () => {
    expect(first(input([SOL(3518), row("WEN", 34650)])).line).toBe("91% of this wallet is one token: WEN ($34,650).");
    expect(first({ ...input([SOL(3518), row("WEN", 34650)]), viewer: "owner" }).line).toBe("91% of your wallet is one token: WEN ($34,650).");
    expect(first(input([row("CRCLx", 11293)])).line).toBe("All of this wallet is one token: CRCLx ($11,293).");
    expect(kinds(input([SOL(50), row("A", 50)]))).toContain("one_token");
    expect(kinds(input([SOL(50.01), row("A", 49.99)]))).not.toContain("one_token");
    expect(kinds(input([SOL(900), row("A", 100)]))).not.toContain("one_token");
  });
});

describe("rule 5: a tokenized stock moved", () => {
  const stock = row("SPACEx", 290, { change24hPct: 6 });
  const rwa = { [stock.mint]: { mint: stock.mint, rwaId: "spacex", name: "SpaceX", issuer: "xStocks", otherIssuers: [], priceUsd: 1, referenceUsd: 1, callIds: [] } };
  const w = (pct: number) => why(stock, false, { verdict: "SpaceX itself moved", basis: { evidence: EVIDENCE, other: { kind: "stock", pct }, sol: 0.5, isSol: false, answer: "same" } });
  it("its versions' move and what is held", () => {
    // A "same" answer is a cause too: rule 2b would take it when big enough; here $16 is under $50.
    const i = input([SOL(1000), stock], { rwa, whys: { [stock.mint]: w(6.1) } });
    expect(first(i).line).toBe("SpaceX moved +6.1% over the last day across its tokenized versions; this wallet holds $290 of it.");
    expect(first({ ...i, viewer: "owner" }).line).toBe("SpaceX moved +6.1% over the last day across its tokenized versions; you hold $290 of it.");
  });
  it("threshold: worth $50, versions moved 2%", () => {
    expect(kinds(input([SOL(1000), stock], { rwa, whys: { [stock.mint]: w(1.9) } }))).not.toContain("stock_moved");
    const small = row("SPACEx", 49, { change24hPct: 6 });
    expect(kinds(input([SOL(1000), small], { rwa, whys: { [small.mint]: w(6.1) } }))).not.toContain("stock_moved");
  });
});

describe("rule 6: housekeeping, the owner's wallet only", () => {
  const solRow = SOL(1000, { priceUsd: 130, amount: 1000 / 130 });
  it("SOL in empty accounts from 0.05 SOL; never on someone else's wallet", () => {
    const i = input([solRow], { viewer: "owner", emptyAccounts: { count: 359, lamports: 732_000_000 } });
    expect(first(i).line).toBe("About 0.73 SOL ($95) sits in 359 empty token accounts in your wallet; closing them gives it back to you.");
    expect(kinds({ ...i, viewer: "other" })).toEqual(["quiet"]);
    expect(kinds(input([solRow], { viewer: "owner", emptyAccounts: { count: 20, lamports: HOUSEKEEPING_MIN_SOL * 1e9 - 1 } }))).toEqual(["quiet"]);
  });
});

// ------------------------------------------------------------------------------------------- quiet and order

describe("nothing stands out", () => {
  it("one line, with what the wallet holds in one clause", () => {
    expect(topFindings(input([SOL(5843.65)]))).toHaveLength(1);
    expect(first(input([SOL(5843.65)])).line).toBe("Nothing stands out in this wallet today. It holds $5,844, all in SOL.");
    expect(first({ ...input([SOL(5843.65)]), viewer: "owner" }).line).toBe("Nothing stands out in your wallet today. It holds $5,844, all in SOL.");
    expect(first(input([SOL(800), row("USDC", 200)])).line).toBe("Nothing stands out in this wallet today. It holds $1,000, mostly SOL (80%).");
    expect(first(input([SOL(30), row("USDC", 40), row("B", 30)])).line).toBe("Nothing stands out in this wallet today. It holds $100 across 3 tokens.");
    expect(first(input([])).line).toBe("Nothing stands out in this wallet today. It holds nothing Chief can put a price on.");
    expect(first(input([SOL(10)]))).toMatchObject({ kind: "quiet", rule: 0, at: AT });
  });
});

describe("the order, the cap, and the figures", () => {
  it("rule 1, then the money, then the rest; three at most; one of each kind", () => {
    const wen = row("WEN", 34650, { paid: 140000, reserveUsd: 10_000_000 });
    const i = input([SOL(3518), wen], { hidden: [row("Z", 500, { reserveUsd: 1, coinListed: false })], trading: readingWith([rebuyF(32, 37)]), viewer: "owner", emptyAccounts: { count: 50, lamports: 100_000_000 } });
    expect(kinds(i)).toEqual(["not_counted", "paid_vs_now", "rebuy_after_loss"]);
  });
  it("every figure in a line is one of its figures, each with its calls", () => {
    const wen = row("WEN", 34650, { paid: 140000 });
    for (const f of topFindings(input([SOL(3518), wen], { trading: readingWith([fallers(4599, 1366)]) }))) {
      for (const fig of f.figures) {
        expect(f.line).toContain(fig.display);
        expect(fig.id).toMatch(/^f\d+$/);
      }
      expect(f.figures.some((fig) => fig.callIds.length > 0)).toBe(true);
    }
  });
  it("never 'you' on someone else's wallet; never 'this wallet' on the owner's", () => {
    const wen = row("WEN", 34650, { paid: 140000 });
    const rich = (viewer: "owner" | "other") => input([SOL(3518), wen], { viewer, trading: readingWith([fallers(4599, 1366), rebuyF(32, 37, 50), holdF(100)]) });
    for (const f of topFindings(rich("other"))) expect(f.line).not.toMatch(/\b(you|your)\b/i);
    for (const f of topFindings(rich("owner"))) expect(f.line).not.toMatch(/this wallet/i);
  });
});
