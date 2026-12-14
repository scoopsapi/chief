// topFindings on the 30 live wallets of the Dec 12 evaluation (chief-eval/findings.md), converted from its raw records
// (test/fixtures/eval-wallets.json: labels only, no addresses). Each record kept the wallet's top six holdings, its
// hidden ones, its whys, its tokenized stocks and its trading reading; the rest of its total stands as one row with no
// buy price. The evaluation's simulation (rule.py) is the expected headline, for the wallets named below.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { topFindings, type FindingInput } from "../src/core/topFinding";
import { TRADING_VERSION } from "../src/core/tradingFresh";
import { WHY_VERSION } from "../src/core/whyFresh";
import type { Evidence } from "../src/core/verdict";
import type { Fact, FindingKind, HoldingRow, HoldingWhy, Portfolio, RwaInfo, TradingAnalysis, TradingFinding } from "../src/core/types";

type Rec = {
  label: string;
  asOf: string;
  totalUsd: number;
  top: { symbol: string; valueUsd: number; sharePct: number; ch24: number | null; avgBuy: number | null; vsBuyPct: number | null; reserveUsd: number | null; listed: boolean | null; pnl: { b: number; s: number; r: number; ab: number } | null }[];
  hidden: { symbol: string; valueUsd: number; reserveUsd: number | null; reason: string }[];
  rwa: { mint: string; name: string; valueUsd: number }[];
  whys: { mint: string; symbol: string | null; valueUsd: number | null; change24hPct: number | null; answer: string; verdict: string }[];
  trading: { status: string; findings: { id: TradingFinding["id"]; facts: string[] }[] };
  simulated: string;
};
const recs = (JSON.parse(readFileSync(new URL("./fixtures/eval-wallets.json", import.meta.url), "utf8")) as { wallets: Rec[] }).wallets;

/** The evaluation's filler answers (rule.py FILLER): any other answer counted as a cause in its simulation. */
const FILLER = new Set(["small", "small_news", "no_clear_cause", "in_the_news", "sol_market", "market"]);
const EVIDENCE: Evidence = { movePct: 0, windowMinutes: 1440, moveCallIds: [], topSeller: null, topBuyer: null, bigSellsUsd: null, bigBuysUsd: null, windowVolumeUsd: null, tradeCallIds: [], sector: null, liquidityRemovedPct: null, liquidityCallIds: [], news48h: 0, newsCallIds: [], holdersChange24hPct: null, holderCallIds: [] };
const WSOL = "So11111111111111111111111111111111111111112";
const fakeMint = (label: string, s: string) => `${label}-${s}`;
const num = (display: string) => Number(display.replace("−", "-").replace(/[^\d.-]/g, ""));

function toInput(w: Rec): FindingInput {
  const whyBySymbol = new Map(w.whys.filter((x) => x.symbol).map((x) => [x.symbol as string, x]));
  const rwaByValue = (v: number) => w.rwa.find((r) => Math.abs((r.valueUsd ?? -1) - v) < 0.01 && v > 0);
  const bought: NonNullable<FindingInput["bought"]> = {};
  const rows: HoldingRow[] = w.top.map((t) => {
    const mint = t.symbol === "SOL" ? WSOL : (whyBySymbol.get(t.symbol)?.mint ?? rwaByValue(t.valueUsd)?.mint ?? fakeMint(w.label, t.symbol));
    const base = { mint, symbol: t.symbol, name: null, valueUsd: t.valueUsd, change24hPct: t.ch24, vsBuyPct: t.vsBuyPct, ...(t.symbol === "SOL" ? { native: true } : {}), ...(t.reserveUsd !== null ? { reserveUsd: t.reserveUsd } : {}), ...(t.listed !== null ? { coinListed: t.listed } : {}) };
    if (t.avgBuy === null || t.vsBuyPct === null || !(t.avgBuy > 0)) return { ...base, amount: t.valueUsd, priceUsd: 1, avgBuyUsd: null };
    // The real price now (its average buy price moved by vsBuyPct) and the amount held at it.
    const price = t.avgBuy * (1 + t.vsBuyPct / 100);
    // The token amounts bought and sold, from the record's dollars: bought $ / average buy price, and (sold $ − realized
    // result) / average buy price (CoinGecko's realized result is the sales against the average buy price).
    if (t.pnl && t.pnl.ab > 0) bought[mint] = { boughtAmount: t.pnl.b / t.pnl.ab, soldAmount: (t.pnl.s - t.pnl.r) / t.pnl.ab, sells: t.pnl.s > 0 ? 1 : 0 };
    return { ...base, amount: t.valueUsd / price, priceUsd: price, avgBuyUsd: t.avgBuy };
  });
  // The rest of the total, past the six kept: ten equal rows with no buy price (never one big token of its own).
  const rest = Math.round((w.totalUsd - rows.reduce((s, r) => s + (r.valueUsd ?? 0), 0)) * 100) / 100;
  if (rest >= 0.1) for (let i = 0; i < 10; i++) rows.push({ mint: fakeMint(w.label, `rest${i}`), symbol: `REST${i}`, name: null, amount: rest / 10, priceUsd: 1, valueUsd: rest / 10, change24hPct: 0, avgBuyUsd: null, vsBuyPct: null });
  const hidden: HoldingRow[] = w.hidden.map((h) => ({ mint: fakeMint(w.label, `hidden-${h.symbol}`), symbol: h.symbol, name: null, amount: h.valueUsd, priceUsd: 1, valueUsd: h.valueUsd, change24hPct: null, avgBuyUsd: null, vsBuyPct: null, ...(h.reserveUsd !== null ? { reserveUsd: h.reserveUsd } : {}), coinListed: false }));
  const rwa: Record<string, RwaInfo> = Object.fromEntries(w.rwa.map((r) => [r.mint, { mint: r.mint, rwaId: r.name, name: r.name, issuer: "", otherIssuers: [], priceUsd: null, referenceUsd: null, callIds: [] }]));
  const whys: Record<string, HoldingWhy> = Object.fromEntries(
    w.whys.map((x) => {
      // A stock that followed its other versions: their move, read from the line ("moved +6.1% over the day").
      const m = x.answer === "same" && rwa[x.mint] ? x.verdict.match(/moved ([+−-][\d.]+)%/) : null;
      const why: HoldingWhy = {
        v: WHY_VERSION,
        mint: x.mint,
        at: w.asOf,
        windowMinutes: 1440,
        changePct: x.change24hPct,
        verdict: x.verdict,
        also: [],
        checked: [],
        callIds: ["cg-why"],
        ...(m ? { basis: { evidence: EVIDENCE, other: { kind: "stock" as const, pct: num(m[1]) }, sol: null, isSol: false, answer: "same" } } : {}),
      };
      return [x.mint, why];
    }),
  );
  const answers = new Map(w.whys.map((x) => [x.mint, x.answer]));
  const fact = (display: string): Fact => {
    const usd = /^[+−-]?\$/.test(display);
    const text = !/\d/.test(display) || /hours?|minutes?|days?/.test(display);
    return { id: "t", label: "", value: text ? display : num(display), unit: usd ? "usd" : text ? "text" : "count", display, callIds: ["cg-trades"], asOf: w.asOf };
  };
  const trading: TradingAnalysis = {
    v: TRADING_VERSION,
    at: w.asOf,
    status: w.trading.status as TradingAnalysis["status"],
    window: { from: "", to: w.asOf, days: 30, complete: true },
    trades: 0,
    tradesPerDay: null,
    sol: null,
    findings: w.trading.findings.map((f) => ({ id: f.id, line: "", facts: f.facts.map(fact) })),
    wording: "template",
    calls: [],
  };
  const total = rows.reduce((s, r) => s + (r.valueUsd ?? 0), 0);
  const portfolio: Portfolio = { asOf: w.asOf, valueUsd: total, change24hPct: null, holdings: rows, more: { count: 0, valueUsd: 0 }, unpriced: 0, hidden, callIds: ["hel-1"] };
  return {
    at: w.asOf,
    viewer: "other",
    portfolio,
    rows: [...rows, ...hidden],
    callIds: { pnl: "cg-pnl", markets: {}, prices: ["cg-price"], accounts: ["hel-1"], solUsd: "cg-sol" },
    trading,
    whys,
    rwa,
    bought,
    hasCause: (why) => !FILLER.has(answers.get(why.mint) ?? "no_clear_cause"),
  };
}

const KIND: Record<string, FindingKind> = {
  "A not counted": "not_counted",
  "A thin market": "thin_market",
  "B paid vs now": "paid_vs_now",
  "B paid vs now (one)": "paid_vs_now",
  "C move + cause": "move_cause",
  "D added to fallers": "added_to_fallers",
  "D held losers": "hold_losers",
  "D rebought": "rebuy_after_loss",
  "E concentration": "one_token",
  "F stock moved": "stock_moved",
  NOTHING: "quiet",
};

const byLabel = new Map(recs.map((w) => [w.label, w]));
const headline = (label: string) => topFindings(toInput(byLabel.get(label)!))[0];

describe("the evaluation's 30 live wallets", () => {
  it("every wallet gets one to three findings, each with a line and figures", () => {
    expect(recs).toHaveLength(30);
    for (const w of recs) {
      const f = topFindings(toInput(w));
      expect(f.length).toBeGreaterThanOrEqual(1);
      expect(f.length).toBeLessThanOrEqual(3);
      for (const x of f) {
        expect(x.line.length).toBeGreaterThan(20);
        expect(x.line).not.toMatch(/\b(you|your)\b/i);
      }
    }
  });

  // The wallets whose headline the evaluation's simulation and this rule agree on (see the report for the others).
  const AGREE: [string, FindingKind][] = [
    ["mstr-1", "quiet"],
    ["fart-1", "one_token"],
    ["jito-2", "one_token"],
    ["pump-3", "quiet"],
    ["pump-1", "hold_losers"],
    ["fart-2", "rebuy_after_loss"],
    ["bonk-1", "hold_losers"],
    ["ex-memes", "added_to_fallers"],
    ["aapl-3", "paid_vs_now"],
    ["jito-1", "move_cause"],
    ["ex-bigbet", "hold_losers"],
    ["aapl-5", "paid_vs_now"],
    ["mstr-5", "quiet"],
    ["mstr-3", "quiet"],
    ["jup-1", "not_counted"],
    ["aapl-6", "paid_vs_now"],
    ["crcl-3", "stock_moved"],
    ["wif-3", "one_token"],
    ["tsla-4", "thin_market"],
    ["spy-2", "quiet"],
    ["crcl-4", "paid_vs_now"],
    ["mstr-2", "paid_vs_now"],
    ["nvda-3", "paid_vs_now"],
    ["bonk-3", "paid_vs_now"],
    ["ex-stocks", "stock_moved"],
  ];
  it.each(AGREE)("%s: %s first, as simulated", (label, kind) => {
    expect(KIND[byLabel.get(label)!.simulated]).toBe(kind);
    expect(headline(label).kind).toBe(kind);
  });

  // Where they differ, and why. The report's rule takes rule 2 as the largest in dollars of 2a, 2b and 2c; its
  // simulation script ranked 2a before 2b before 2c whatever the dollars. And three wallets' moves were explained by
  // causes the why rules do not have yet (a pool under a day old, trading 10 times the pool, holders up 10% in a day).
  const DIFFER: [string, FindingKind, string][] = [
    ["punch-2", "added_to_fallers", "rule 2 by dollars: $362 lost on adds against $85 since bought"],
    ["pump-2", "added_to_fallers", "rule 2 by dollars: $1,745 lost on adds against $198 since bought"],
    ["punch-1", "added_to_fallers", "BEAT's +$403 needs a new cause; $3,233 lost on adds is larger anyway"],
    ["punch-3", "added_to_fallers", "Punch's +$700 needs a new cause (then it leads)"],
    ["aapl-2", "added_to_fallers", "Milwaukee's −$224 needs a new cause (then it leads)"],
  ];
  it.each(DIFFER)("%s: %s first (%s)", (label, kind) => {
    expect(headline(label).kind).toBe(kind);
  });

  it("all 30 are accounted for: agreeing or explained", () => {
    expect(new Set([...AGREE.map((a) => a[0]), ...DIFFER.map((d) => d[0])])).toEqual(new Set(recs.map((w) => w.label)));
  });

  it("the lines on the report's examples", () => {
    // The record kept six holdings: the rest of the wallet has no buy price here, so the line says how many had one.
    expect(headline("bonk-3").line).toBe("This wallet paid about $139,352 for what it bought and still holds of 6 tokens, at its average buy prices. That is worth $35,032 now (−75%).");
    // Only the 99 CRCLx it bought and still holds, of about 250 held (Dec 12 review: "paid about $15,350" counted received ones).
    expect(headline("crcl-4").line).toBe("This wallet paid about $6,079 for the 99 CRCLx it bought and still holds, at its average buy price. They are worth $4,470 now (−26%).");
    expect(headline("nvda-3").line).toBe("This wallet paid about $57,729 for the 1,400,336 SI it bought and still holds, at its average buy price. They are worth $21,267 now (−63%).");
    // TSLAx: 0.2 of the 2.9 held were bought, $64 paid against $70 now, under the bar: NVDAx's bought part is the line.
    expect(headline("aapl-3").line).toBe("This wallet paid about $303 for the 1.86 NVDAx it bought and still holds, at its average buy price. They are worth $237 now (−22%).");
    expect(headline("tsla-4").line).toBe("STONKS is 24% of this wallet ($958), but all its trading pools (where it's bought and sold) together hold only $2,163: selling it would move its price a lot.");
    expect(headline("spy-2").line).toBe("Nothing stands out in this wallet today. It holds $5,844, all in SOL.");
    expect(headline("punch-1").kind).toBe("added_to_fallers");
    expect(headline("punch-1").line).toBe("In the last 30 days this wallet put $4,599 into tokens after they had dropped well below its earlier buy. At today's prices those buys would be worth $1,366.");
  });
});
