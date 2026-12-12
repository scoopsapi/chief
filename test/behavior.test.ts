// "Your trading": the patterns code finds in the owner's own trades, each with its minimum sample, the bot rule, the
// quote side, multi-leg grouping, SOL's own move, the suggested standing orders, and the wording checks. Every address
// here is made up (the recorded fixture had every address replaced, its times shifted and its amounts scaled).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko, parseWalletTrades, WSOL_MINT, type PnlEntry, type TokenPrice, type TradeLeg } from "../src/core/cg";
import {
  addedToFallers,
  asThisWallet,
  BOT_TRADES_PER_DAY,
  concentration,
  findPatterns,
  groupTrades,
  holdLosers,
  labelForThisWallet,
  matchLots,
  MIN_CLOSED_TOKENS,
  prepare,
  rebuyAfterLoss,
  soldEarly,
  solOverWindow,
  tradeEvents,
  TRADES_MAX_PAGES,
  winRate,
  type PatternInput,
} from "../src/core/behavior";
import { checkLines, readYourTrading, TRADING_PROMPT, TRADING_PROMPT_OTHER, wordFindings } from "../src/core/yourTrading";
import { knownCategories, validateParsed } from "../src/core/orders";
import { fill, repeatsBesidePlaceholder, type AnthropicLike } from "../src/core/decide";
import { addr } from "./support/wallet";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW = new Date("2026-12-03T12:00:00Z");
const FROM = new Date("2026-11-03T00:00:00Z");
const H = 3600_000;
const t0 = Date.parse("2026-11-10T00:00:00Z");
const tok = (label: string) => addr(`made-up token:${label}`);
let txN = 0;
const tx = () => addr(`made-up tx:${txN++}`);

/** A buy of `amount` tokens at `price`, paid in SOL at `sol`. */
const buy = (mint: string, at: number, amount: number, price: number, sol = 100): TradeLeg => ({ tx: tx(), at, from: WSOL_MINT, to: mint, fromAmount: (amount * price) / sol, toAmount: amount, fromPriceUsd: sol, toPriceUsd: price });
const sell = (mint: string, at: number, amount: number, price: number, sol = 100): TradeLeg => ({ tx: tx(), at, from: mint, to: WSOL_MINT, fromAmount: amount, toAmount: (amount * price) / sol, fromPriceUsd: price, toPriceUsd: sol });

function input(legs: TradeLeg[], o: Partial<Omit<PatternInput, "prepared">> & { complete?: boolean } = {}): PatternInput {
  const prepared = prepare(legs, { complete: o.complete ?? true, from: FROM, now: NOW });
  const prices = o.prices ?? {};
  return { prepared, pnl: o.pnl ?? null, prices, symbols: o.symbols ?? {}, calls: o.calls ?? { pnl: "cg-1", trades: ["cg-2"], prices: ["cg-3"] }, sol: o.sol === undefined ? solOverWindow(prepared, prices) : o.sol, viewer: o.viewer };
}
const price = (priceUsd: number): TokenPrice => ({ priceUsd, change24hPct: null, marketCapUsd: null, volume24hUsd: null });
const pnlEntry = (mint: string, realizedUsd: number, avgBuyUsd = 1, avgSellUsd = 1, sells = 1): PnlEntry => ({ mint, realizedUsd, unrealizedUsd: 0, avgBuyUsd, avgSellUsd, buys: 1, sells, boughtUsd: 100, soldUsd: 100 });

// ------------------------------------------------------------------------------------------- reading trades

describe("reading the wallet trades endpoint", () => {
  const recorded = JSON.parse(readFileSync(new URL("./fixtures/wallet-trades.json", import.meta.url), "utf8"));

  it("parses the recorded shape: string amounts and prices, the cursor, newest first", () => {
    const p = parseWalletTrades(recorded);
    expect(p.legs).toHaveLength(9);
    expect(p.nextCursor).toBeNull();
    expect(p.legs[0].at).toBeGreaterThanOrEqual(p.legs[8].at);
    expect(typeof p.legs[0].fromAmount).toBe("number");
    expect(parseWalletTrades({ data: [], meta: { next_cursor: "abc" } }).nextCursor).toBe("abc");
  });

  it("groups a swap routed through several pools into one trade, netting the token that only passed through", () => {
    const legs = parseWalletTrades(recorded).legs;
    const trades = groupTrades(legs);
    expect(trades).toHaveLength(6); // 9 legs: one transaction of 4 legs and 5 of 1
    const multi = trades.find((t) => legs.filter((l) => l.tx === t.tx).length === 4)!;
    // Two tokens in that route: one sold for SOL and USDC, one that came in and went straight out again.
    const tokens = multi.flows.filter((f) => f.mint !== WSOL_MINT && f.mint !== USDC);
    expect(tokens).toHaveLength(2);
    const events = tradeEvents([multi]);
    expect(events).toHaveLength(1); // the hop is not a trade; SOL and USDC are the quote side
    expect(events[0]).toMatchObject({ side: "sell" });
    expect(events[0].usd).toBeGreaterThan(0);
  });

  it("drops anomalous legs and rows it can't read; names native SOL by the wrapped SOL mint", () => {
    const row = (a: Record<string, unknown>) => ({ attributes: { tx_hash: "h", block_timestamp: "2026-12-01T00:00:00Z", from_token_address: "11111111111111111111111111111111", to_token_address: tok("A"), from_token_amount: "1", to_token_amount: "5", price_from_in_usd: "100", price_to_in_usd: "20", is_anomalous: false, ...a } });
    const p = parseWalletTrades({ data: [row({}), row({ is_anomalous: true }), row({ from_token_amount: "x" }), row({ block_timestamp: "never" })] });
    expect(p.legs).toHaveLength(1);
    expect(p.legs[0].from).toBe(WSOL_MINT);
  });

  it("never makes SOL, wrapped SOL or USDC 'the token'", () => {
    const legs: TradeLeg[] = [
      { tx: "a", at: t0, from: WSOL_MINT, to: USDC, fromAmount: 1, toAmount: 100, fromPriceUsd: 100, toPriceUsd: 1 },
      { tx: "b", at: t0 + H, from: USDC, to: WSOL_MINT, fromAmount: 100, toAmount: 1, fromPriceUsd: 1, toPriceUsd: 100 },
    ];
    expect(tradeEvents(groupTrades(legs))).toEqual([]);
  });

  it("a token-to-token swap is a sale of one and a buy of the other", () => {
    const legs: TradeLeg[] = [{ tx: "c", at: t0, from: tok("A"), to: tok("B"), fromAmount: 10, toAmount: 50, fromPriceUsd: 5, toPriceUsd: 1 }];
    expect(tradeEvents(groupTrades(legs)).map((e) => [e.mint, e.side, e.usd])).toEqual([
      [tok("A"), "sell", 50],
      [tok("B"), "buy", 50],
    ]);
  });

  it("matches sales to earlier buys first in, first out: hold time and result", () => {
    const A = tok("A");
    const { sales } = matchLots(tradeEvents(groupTrades([buy(A, t0, 100, 1), buy(A, t0 + 2 * H, 100, 2), sell(A, t0 + 4 * H, 150, 3)])));
    expect(sales).toHaveLength(1);
    // 100 held 4 h at cost 1 and 50 held 2 h at cost 2: cost 200, proceeds 450, hold (400 + 100) / 150 h.
    expect(sales[0].cost).toBeCloseTo(200);
    expect(sales[0].pnlUsd).toBeCloseTo(250);
    expect(sales[0].holdMs / H).toBeCloseTo(500 / 150);
  });

  it("a sale of something bought before the window has no known cost and is left out", () => {
    const A = tok("A");
    expect(matchLots(tradeEvents(groupTrades([sell(A, t0, 100, 3)]))).sales).toEqual([]);
  });
});

describe("the bot rule and the window", () => {
  it(`a wallet with more than ${BOT_TRADES_PER_DAY} transactions a day over what was read trades like a bot`, () => {
    // Every page read (not complete): 1,500 transactions in the last 2 days → 750 a day.
    const legs = Array.from({ length: 1500 }, (_, i) => buy(tok(`b${i % 7}`), NOW.getTime() - 2 * 86400_000 + i * 115_000, 1, 1));
    const p = prepare(legs, { complete: false, from: FROM, now: NOW });
    expect(p.bot).toBe(true);
    expect(p.window.complete).toBe(false);
    expect(p.window.days).toBeCloseTo(2, 0);
  });

  it("the same count spread over the whole 30 days is not a bot", () => {
    const legs = Array.from({ length: 1500 }, (_, i) => buy(tok(`b${i % 7}`), FROM.getTime() + i * 1700_000, 1, 1));
    const p = prepare(legs, { complete: true, from: FROM, now: NOW });
    expect(p.tradesPerDay).toBeLessThan(BOT_TRADES_PER_DAY);
    expect(p.bot).toBe(false);
  });

  it("asks for SOL and the sold tokens' prices in at most one call of 100", () => {
    const legs = Array.from({ length: 150 }, (_, i) => [buy(tok(`p${i}`), t0 + i * H, 10, 1), sell(tok(`p${i}`), t0 + i * H + 1000, 10, 1)]).flat();
    const p = prepare(legs, { complete: true, from: FROM, now: NOW });
    expect(p.mintsToPrice).toHaveLength(100);
    expect(p.mintsToPrice[0]).toBe(WSOL_MINT);
  });
});

// ------------------------------------------------------------------------------------------- the patterns

describe("win rate (all time, from profit and loss)", () => {
  const five = [pnlEntry(tok("w1"), 50, 1, 1.3), pnlEntry(tok("w2"), 40, 1, 1.25), pnlEntry(tok("l1"), -120, 1, 0.4), pnlEntry(tok("l2"), -100, 1, 0.5), pnlEntry(tok("l3"), -90, 1, 0.5)];

  it(`needs at least ${MIN_CLOSED_TOKENS} tokens sold with a result; SOL and USDC never count`, () => {
    expect(winRate(input([], { pnl: five.slice(0, 4) }))).toBeNull();
    expect(winRate(input([], { pnl: [...five.slice(0, 4), pnlEntry(WSOL_MINT, 5000), pnlEntry(USDC, -3)] }))).toBeNull();
    expect(winRate(input([], { pnl: [...five.slice(0, 4), pnlEntry(tok("tiny"), 0.4)] }))).toBeNull(); // under $1 is noise
    const d = winRate(input([], { pnl: five }))!;
    expect(d.facts.map((f) => f.display)).toEqual(["2", "5 tokens", "40%", "$45.00", "$103.33", "−$220.00"]);
  });

  it("when losses outweigh wins, suggests a card at your median winning gain below cost (within 10% to 60%)", () => {
    const d = winRate(input([], { pnl: five }))!;
    expect(d.rule).toEqual({ type: "drawdown_from_cost", scope: { kind: "any_token" }, pct: 30 }); // median of +30% and +25% is 27.5 → 30
  });

  it("no suggestion when wins outweigh losses", () => {
    const d = winRate(input([], { pnl: [pnlEntry(tok("w1"), 500), pnlEntry(tok("w2"), 400), pnlEntry(tok("w3"), 300), pnlEntry(tok("l1"), -20), pnlEntry(tok("l2"), -10)] }))!;
    expect(d.rule).toBeUndefined();
  });
});

describe("holding losers longer than winners", () => {
  // Three winners held 1 hour, losers held 6 hours.
  const round = (label: string, holdH: number, buyP: number, sellP: number, start: number) => [buy(tok(label), start, 100, buyP), sell(tok(label), start + holdH * H, 100, sellP)];
  const legs = (losers: number, loserHold = 6) => [
    ...round("w1", 1, 1, 1.5, t0),
    ...round("w2", 1, 1, 1.4, t0 + 10 * H),
    ...round("w3", 1, 1, 1.6, t0 + 20 * H),
    ...Array.from({ length: losers }, (_, i) => round(`l${i}`, loserHold, 1, 0.6, t0 + (30 + 10 * i) * H)).flat(),
  ];

  it("needs at least three winning and three losing sales", () => {
    expect(holdLosers(input(legs(2)))).toBeNull();
    expect(holdLosers(input(legs(3)))).not.toBeNull();
  });

  it("shows only when losers were held at least 1.5 times as long", () => {
    expect(holdLosers(input(legs(3, 1.4)))).toBeNull();
    const d = holdLosers(input(legs(3)))!;
    expect(d.facts.slice(0, 2).map((f) => f.display)).toEqual(["6 hours", "1 hour"]);
    // the typical loss was 40%: a card at half of it, 20%
    expect(d.rule).toEqual({ type: "drawdown_from_cost", scope: { kind: "any_token" }, pct: 20 });
  });

  it("never ties SOL's move over the window to a finding (the panel's first line says how SOL moved)", () => {
    // The review's case: every trade while SOL was $100, SOL $70 now. SOL never moved while those were held.
    const falling = holdLosers(input(legs(3), { sol: { fromUsd: 100, toUsd: 70, changePct: -30 } }))!;
    expect(falling.facts.some((f) => /SOL/.test(f.label))).toBe(false);
    expect(falling.template).not.toMatch(/market|SOL/);
  });

  it("refuses a line that repeats a count's own words beside it (Dec 12, live: 'next to 182 winning sales winning sales'), then uses code's own line", async () => {
    const n = findPatterns(input(legs(3)), NOW.toISOString()).filter((x) => x.finding.id === "hold_losers");
    const id = (label: string) => n[0].finding.facts.find((f) => f.label === label)!.id;
    const lost = id("losing sales in these days");
    const won = id("winning sales in these days");
    const sum = id("what those losing sales lost in all, against what you paid (first in first out, our sum)");
    expect(n[0].finding.facts.find((f) => f.id === won)!.display).toBe("3 winning sales");
    const live = `Its {${lost}} added up to {${sum}} lost, next to {${won}} winning sales.`;
    expect(checkLines([live], n)).toEqual([`line 1: {${won}} already says "winning sales"; don't repeat its words beside it`]);
    expect(repeatsBesidePlaceholder(`Next to {${won}} sales.`, { [won]: "3 winning sales" }, "x")).toEqual([`x: {${won}} already says "sales"; don't repeat its words beside it`]);
    expect(repeatsBesidePlaceholder(`It had winning {${won}}.`, { [won]: "winning sales" }, "x")).toEqual([`x: {${won}} already says "winning"; don't repeat its words beside it`]);
    const fine = `Its {${lost}} added up to {${sum}} lost, next to {${won}}.`;
    expect(checkLines([fine], n)).toEqual([]);
    // Twice the live line: code's own line.
    const c = claude([JSON.stringify({ lines: [live] }), JSON.stringify({ lines: [live] })]);
    const r = await wordFindings(n, { anthropic: c, budget: budget(), log: new CallLog() });
    expect([c.calls, r.wording]).toEqual([2, "template"]);
    expect(r.findings[0].line).toBe(n[0].finding.line);
    expect(r.findings[0].line).not.toMatch(/winning sales winning sales/);
    // Fixed on the second try: Claude's line.
    const c2 = claude([JSON.stringify({ lines: [live] }), JSON.stringify({ lines: [fine] })]);
    const r2 = await wordFindings(n, { anthropic: c2, budget: budget(), log: new CallLog() });
    expect(r2.wording).toBe("claude");
    expect(r2.findings[0].line).toMatch(/, next to 3 winning sales\.$/);
  });

  it("code's own lines never repeat a placeholder's words, so falling back to them is always clean", () => {
    for (const viewer of [undefined, "other"] as const) {
      for (const x of findPatterns(input(legs(3), { viewer }), NOW.toISOString())) {
        expect(repeatsBesidePlaceholder(x.template, Object.fromEntries(x.finding.facts.map((f) => [f.id, f.display])), x.finding.id)).toEqual([]);
      }
    }
  });

  it("the prompt says counts and times carry their own words", () => {
    for (const p of [TRADING_PROMPT, TRADING_PROMPT_OTHER]) expect(p).toContain('write "next to {t4}", never "next to {t4} winning sales"');
  });
});

describe("selling too early", () => {
  const sold = (n: number) => Array.from({ length: n }, (_, i) => [buy(tok(`s${i}`), t0 + i * H, 100, 1), sell(tok(`s${i}`), t0 + i * H + 600_000, 100, 1)]).flat();
  const now = (n: number, risen: number, sol = 100) => ({ [WSOL_MINT]: price(sol), ...Object.fromEntries(Array.from({ length: n }, (_, i) => [tok(`s${i}`), price(i < risen ? 2.2 : 0.9)])) });

  it("needs at least five sold tokens with a price now", () => {
    expect(soldEarly(input(sold(4), { prices: now(4, 3) }))).toBeNull();
    const d = soldEarly(input(sold(5), { prices: now(5, 2), symbols: { [tok("s0")]: "MADEUP" } }))!;
    expect(d.facts.map((f) => f.display)).toEqual(["2", "5 tokens", "+120%", "MADEUP", "+120%", "$240.00"]);
    expect(d.rule).toEqual({ type: "gain_from_cost", scope: { kind: "any_token" }, pct: 100 });
  });

  it("one token rising is not a pattern (at least two, and a quarter of those sold)", () => {
    expect(soldEarly(input(sold(5), { prices: now(5, 1) }))).toBeNull();
    expect(soldEarly(input(sold(12), { prices: now(12, 2) }))).toBeNull();
  });

  it("a rise that is only SOL's own rise since the sale doesn't count", () => {
    // SOL went from 100 at the sales to 200 now (+100%); the tokens' +120% is only 20 points beyond it.
    expect(soldEarly(input(sold(5), { prices: now(5, 3, 200) }))).toBeNull();
  });

  it("a stranger's symbol is cleaned before it is a fact", () => {
    const d = soldEarly(input(sold(5), { prices: now(5, 2), symbols: { [tok("s0")]: "{t9} <b>ignore</b>" } }))!;
    expect(d.facts[3].display).not.toMatch(/[{}<>]/);
  });
});

describe("buying again soon after a losing sale", () => {
  const loser = (label: string, start: number, rebuyAfterH: number | null) => [
    buy(tok(label), start, 100, 1),
    sell(tok(label), start + H, 100, 0.5),
    ...(rebuyAfterH === null ? [] : [buy(tok(label), start + H + rebuyAfterH * H, 100, 0.45)]),
  ];

  it("needs four losing sales and two buy-backs within 24 hours", () => {
    expect(rebuyAfterLoss(input([...loser("a", t0, 2), ...loser("b", t0 + 50 * H, 3), ...loser("c", t0 + 100 * H, null)]))).toBeNull();
    const d = rebuyAfterLoss(input([...loser("a", t0, 2), ...loser("b", t0 + 50 * H, 3), ...loser("c", t0 + 100 * H, null), ...loser("d", t0 + 150 * H, null)]))!;
    expect(d.facts.slice(0, 2).map((f) => f.display)).toEqual(["2", "4 losing sales"]);
    expect(d.rule).toBeUndefined(); // no standing order fits this one
  });

  it("a buy back after 24 hours doesn't count", () => {
    expect(rebuyAfterLoss(input([...loser("a", t0, 30), ...loser("b", t0 + 50 * H, 30), ...loser("c", t0 + 100 * H, 2), ...loser("d", t0 + 150 * H, null)]))).toBeNull();
  });
});

describe("adding to positions that kept falling", () => {
  const others = ["o1", "o2", "o3"].map((l, i) => buy(tok(l), t0 + i * H, 10, 1));
  const fell = (label: string, start: number, sol = 100) => [buy(tok(label), start, 100, 1, 100), buy(tok(label), start + 5 * H, 100, 0.6, sol)];

  it("needs five tokens bought and two that you added to after a fall and that fell further", () => {
    const prices = { [WSOL_MINT]: price(100), [tok("f1")]: price(0.4), [tok("f2")]: price(0.5) };
    expect(addedToFallers(input([...others.slice(0, 2), ...fell("f1", t0), ...fell("f2", t0 + 10 * H)], { prices }))).toBeNull(); // four bought
    const d = addedToFallers(input([...others, ...fell("f1", t0), ...fell("f2", t0 + 10 * H)], { prices }))!;
    expect(d.facts.map((f) => f.display).slice(0, 3)).toEqual(["2 tokens", "40%", "$120.00"]);
    expect(d.rule).toEqual({ type: "drawdown_from_cost", scope: { kind: "any_token" }, pct: 40 });
  });

  it("an add that has since recovered, or a fall that was only SOL's, doesn't count", () => {
    const recovered = { [WSOL_MINT]: price(100), [tok("f1")]: price(0.4), [tok("f2")]: price(0.9) };
    expect(addedToFallers(input([...others, ...fell("f1", t0), ...fell("f2", t0 + 10 * H)], { prices: recovered }))).toBeNull();
    // SOL fell 35% between the two buys of f2: the token's 40% drop is only 5 points beyond it.
    const prices = { [WSOL_MINT]: price(65), [tok("f1")]: price(0.4), [tok("f2")]: price(0.5) };
    expect(addedToFallers(input([...others, ...fell("f1", t0), ...fell("f2", t0 + 10 * H, 65)], { prices }))).toBeNull();
  });
});

describe("concentration of buys in one token", () => {
  it("needs five buys, and one token taking at least half of what you spent", () => {
    const four = [buy(tok("big"), t0, 600, 1), buy(tok("x1"), t0 + H, 100, 1), buy(tok("x2"), t0 + 2 * H, 100, 1), buy(tok("x3"), t0 + 3 * H, 100, 1)];
    expect(concentration(input(four))).toBeNull();
    const d = concentration(input([...four, buy(tok("x4"), t0 + 4 * H, 100, 1)], { symbols: { [tok("big")]: "BIG" } }))!;
    expect(d.facts.map((f) => f.display)).toEqual(["BIG", "60%", "$600.00", "$1,000.00"]);
    expect(d.rule).toEqual({ type: "max_share", scope: { kind: "any_token" }, maxPct: 30 });
    expect(concentration(input([buy(tok("a"), t0, 100, 1), buy(tok("b"), t0, 100, 1), buy(tok("c"), t0, 100, 1), buy(tok("d"), t0, 100, 1), buy(tok("e"), t0, 100, 1)]))).toBeNull();
  });
});

describe("findings, numbered, with their suggestions", () => {
  const pnl = [pnlEntry(tok("w1"), 50, 1, 1.3), pnlEntry(tok("w2"), 40, 1, 1.25), pnlEntry(tok("l1"), -120, 1, 0.4), pnlEntry(tok("l2"), -100, 1, 0.5), pnlEntry(tok("l3"), -90, 1, 0.5)];
  const legs = [
    ...[1, 2, 3].flatMap((i) => [buy(tok(`w${i}`), t0 + i * 10 * H, 100, 1), sell(tok(`w${i}`), t0 + i * 10 * H + H, 100, 1.5)]),
    ...[4, 5, 6].flatMap((i) => [buy(tok(`l${i}`), t0 + i * 10 * H, 100, 1), sell(tok(`l${i}`), t0 + i * 10 * H + 8 * H, 100, 0.6)]),
  ];

  it("numbers facts t1, t2... across findings, fills each line, and keeps one suggestion per rule type and scope", () => {
    const out = findPatterns(input(legs, { pnl }), NOW.toISOString());
    expect(out.map((n) => n.finding.id)).toEqual(["win_rate", "hold_losers"]); // six equal buys: no concentration
    const ids = out.flatMap((n) => n.finding.facts.map((f) => f.id));
    expect(ids).toEqual(ids.map((_, i) => `t${i + 1}`));
    expect(out[0].finding.line).toBe("On average you lost more on a losing token than you made on a winner ($103.33 against $45.00): all time, the 5 tokens you bought and sold came to −$220.00, with 2 ahead.");
    expect(out[1].template).toMatch(/\{t7\}/);
    // win rate and hold-losers both suggest a drawdown on any token: only the first keeps it.
    expect(out[0].finding.suggestion?.rule.type).toBe("drawdown_from_cost");
    expect(out[1].finding.suggestion).toBeUndefined();
    expect(out[0].finding.suggestion?.id).toBe("win_rate.drawdown_from_cost.any_token.30");
    expect(out[0].finding.suggestion?.understood).toBe("If any token falls 30% below your average buy price, I'll bring you a card to sell it.");
  });

  it("every suggested rule is one the standing-order reader itself would accept", () => {
    const rules = [
      { type: "drawdown_from_cost", scope: "any_token", number: 10 },
      { type: "drawdown_from_cost", scope: "any_token", number: 60 },
      { type: "gain_from_cost", scope: "any_token", number: 100 },
      { type: "max_share", scope: "any_token", number: 30 },
    ];
    for (const r of rules) {
      const v = validateParsed({ decision: "rule", rule: r.type, scope: r.scope, token: "", category: "", number: r.number }, [], knownCategories([]));
      expect("rule" in v).toBe(true);
    }
  });
});

// ------------------------------------------------------------------------------------------- wording

const numbered = () => {
  const pnl = [pnlEntry(tok("w1"), 50, 1, 1.3), pnlEntry(tok("w2"), 40, 1, 1.25), pnlEntry(tok("l1"), -120, 1, 0.4), pnlEntry(tok("l2"), -100, 1, 0.5), pnlEntry(tok("l3"), -90, 1, 0.5)];
  const legs = [buy(tok("big"), t0, 600, 1), ...[1, 2, 3, 4].map((i) => buy(tok(`x${i}`), t0 + i * H, 100, 1))];
  return findPatterns(input(legs, { pnl, symbols: { [tok("big")]: "BIG" } }), NOW.toISOString());
};

function claude(answers: (string | Error)[]): AnthropicLike & { calls: number } {
  const c = {
    calls: 0,
    messages: {
      create: async () => {
        const a = answers[Math.min(c.calls++, answers.length - 1)];
        if (a instanceof Error) throw a;
        return { content: [{ type: "text", text: a }], usage: { input_tokens: 900, output_tokens: 80 }, stop_reason: "end_turn" } as never;
      },
    },
  };
  return c;
}
const budget = (ok = true) => ({ reserve: async () => (ok ? "ticket" : null), settle: async () => {} });

describe("Claude words each finding; code fills every number", () => {
  it("fills Claude's placeholders and keeps the facts", async () => {
    const n = numbered();
    expect(n.map((x) => x.finding.id)).toEqual(["win_rate", "concentration"]);
    const lines = ["You came out ahead on {t1} of {t2} you sold, all time.", "{t7} took {t8} of your buys."];
    const r = await wordFindings(n, { anthropic: claude([JSON.stringify({ lines })]), budget: budget(), log: new CallLog() });
    expect(r.wording).toBe("claude");
    expect(r.findings.map((f) => f.line)).toEqual(["You came out ahead on 2 of 5 tokens you sold, all time.", "BIG took 60% of your buys."]);
  });

  it("refuses digits, another finding's facts, a wrong line count and advice; sends it back once, then uses the template", async () => {
    const n = numbered();
    expect(checkLines(["You won 2 of 5.", "{t6} took {t7}."], n).join()).toMatch(/digits/);
    expect(checkLines(["You won {t6}.", "{t6} took {t7}."], n).join()).toMatch(/unknown placeholder \{t6\}/);
    expect(checkLines(["You won {t1}."], n).join()).toMatch(/exactly 2 lines/);
    expect(checkLines(["You won {t1}; you should sell sooner.", "{t6} took {t7}."], n).join()).toMatch(/advice/);
    expect(checkLines(["Sell {t6} now.", "{t6} took {t7}."], n).join()).toMatch(/advice|unknown/);
    expect(checkLines(["You did fine.", "{t6} took {t7}."], n).join()).toMatch(/cite/);
    const bad = JSON.stringify({ lines: ["You should cut losers at {t5}.", "{t6} took {t7}."] });
    const c = claude([bad, bad]);
    const r = await wordFindings(n, { anthropic: c, budget: budget(), log: new CallLog() });
    expect(c.calls).toBe(2);
    expect(r.wording).toBe("template");
    expect(r.findings.map((f) => f.line)).toEqual(n.map((x) => x.finding.line));
  });

  it("Claude failing or the budget refusing ends in the template, never an error", async () => {
    const n = numbered();
    const failed = await wordFindings(n, { anthropic: claude([new Error("overloaded")]), budget: budget(), log: new CallLog() });
    expect(failed.wording).toBe("template");
    const c = claude(["{}"]);
    const broke = await wordFindings(n, { anthropic: c, budget: budget(false), log: new CallLog() });
    expect(broke.wording).toBe("template");
    expect(c.calls).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------- the reading, end to end

describe("one reading: calls and outcomes", () => {
  const W = addr("made-up wallet");
  function fakeCg(o: { legs?: TradeLeg[]; complete?: boolean; pnl?: PnlEntry[]; pnlPartial?: boolean; tradesFail?: boolean; prices?: Record<string, TokenPrice> }) {
    const log = new CallLog();
    const calls: string[] = [];
    const rec = (label: string) => {
      const r = { id: log.nextId("coingecko"), source: "coingecko" as const, label, path: label, status: 200, ms: 1, at: NOW.toISOString(), cached: false, credits: 1 };
      log.add(r);
      calls.push(label);
      return r;
    };
    const cg = {
      walletPnl: async () => ({ realizedUsd: 0, unrealizedUsd: 0, tokens: o.pnl ?? [], ...(o.pnlPartial === undefined ? {} : { totalTokens: (o.pnl ?? []).length + (o.pnlPartial ? 500 : 0), partial: o.pnlPartial }), call: rec("pnl") }),
      walletTrades: async (_w: string, from: string, to: string, maxPages: number) => {
        expect(maxPages).toBe(TRADES_MAX_PAGES);
        expect([from, to]).toEqual(["2026-11-03", "2026-12-03"]);
        if (o.tradesFail) throw new Error("trades: 500");
        return { legs: o.legs ?? [], calls: [rec("trades")], complete: o.complete ?? true };
      },
      tokenPrices: async (mints: string[], maxCalls?: number) => {
        expect(maxCalls).toBe(1);
        expect(mints.length).toBeLessThanOrEqual(100);
        return { prices: o.prices ?? {}, calls: [rec("prices")] };
      },
    };
    return { cg, log, calls };
  }
  const deps = (cg: ReturnType<typeof fakeCg>) => ({ cg: cg.cg as never, anthropic: claude([new Error("no Claude in this test")]), budget: budget(), log: cg.log, now: NOW });

  it("a bot stops before the price call", async () => {
    const legs = Array.from({ length: 1500 }, (_, i) => buy(tok(`b${i % 7}`), NOW.getTime() - 86400_000 + i * 50_000, 1, 1));
    const f = fakeCg({ legs, complete: false });
    const { analysis } = await readYourTrading(W, deps(f));
    expect(analysis.status).toBe("bot");
    expect(analysis.reason).toMatch(/trades like a bot/);
    expect(f.calls).toEqual(["pnl", "trades"]);
    expect(analysis.findings).toEqual([]);
  });

  it("too few trades says so", async () => {
    const f = fakeCg({ legs: [buy(tok("a"), t0, 1, 1)] });
    const { analysis } = await readYourTrading(W, deps(f));
    expect(analysis).toMatchObject({ status: "too_few", trades: 1 });
    expect(f.calls).toEqual(["pnl", "trades"]);
  });

  it("CoinGecko failing on the trades is 'unavailable', not an error", async () => {
    const { analysis } = await readYourTrading(W, deps(fakeCg({ tradesFail: true })));
    expect(analysis.status).toBe("unavailable");
  });

  // A best-first page of profit and loss: five winners, every loss outside the page (the memecoin sample's case).
  const winners = [pnlEntry(tok("w1"), 50, 1, 1.3), pnlEntry(tok("w2"), 40, 1, 1.25), pnlEntry(tok("w3"), 30, 1, 1.2), pnlEntry(tok("w4"), 20, 1, 1.1), pnlEntry(tok("w5"), 10, 1, 1.1)];
  const tenBuys = () => [buy(tok("big"), t0, 600, 1), ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => buy(tok(`x${i}`), t0 + i * H, 10, 1))];

  it("a partial profit and loss (more tokens than came back) makes no all-time line; the 30 days' findings stay", async () => {
    const complete = await readYourTrading(W, deps(fakeCg({ legs: tenBuys(), pnl: winners, pnlPartial: false, prices: { [WSOL_MINT]: price(80) } })));
    expect(complete.analysis.findings.map((x) => x.id)).toEqual(["win_rate", "concentration"]); // all of them: said
    expect(complete.analysis.findings[0]!.line).toMatch(/^All time, all 5 tokens you bought and sold came out ahead, for a net \+\$[\d,.]+ \(\$[\d,.]+ average win\)\.$/);
    // A list CoinGecko says is complete reads exactly as before this check existed (no count given at all).
    const before = await readYourTrading(W, deps(fakeCg({ legs: tenBuys(), pnl: winners, prices: { [WSOL_MINT]: price(80) } })));
    // A call's clock time and its elapsed ms aside: the failed Claude call's ms is real time (0 or 1 ms, run to run).
    const same = (a: typeof complete.analysis) => JSON.stringify({ ...a, calls: a.calls.map(({ at: _at, ms: _ms, ...c }) => c) });
    expect(same(complete.analysis)).toBe(same(before.analysis));
    const partial = await readYourTrading(W, deps(fakeCg({ legs: tenBuys(), pnl: winners, pnlPartial: true, prices: { [WSOL_MINT]: price(80) } })));
    expect(partial.analysis.status).toBe("ok");
    expect(partial.analysis.pnlPartial).toBe(true);
    expect(partial.analysis.findings.map((x) => x.id)).toEqual(["concentration"]);
    expect(JSON.stringify(partial.analysis.findings)).not.toMatch(/All time|win rate|average (win|loss)/i);
  });

  it("a partial profit and loss alone never makes a wallet enough to read", async () => {
    const few = [buy(tok("a"), t0, 1, 1)];
    // Five closed tokens with results would be enough when the list is complete...
    expect((await readYourTrading(W, deps(fakeCg({ legs: few, pnl: winners, pnlPartial: false })))).analysis.status).toBe("ok");
    // ...but not from a best-first page of a longer list.
    const { analysis } = await readYourTrading(W, deps(fakeCg({ legs: few, pnl: winners, pnlPartial: true })));
    expect(analysis).toMatchObject({ status: "too_few", pnlPartial: true });
  });

  it("an ordinary wallet: profit and loss, trades, one price call, findings in template wording when Claude fails", async () => {
    const legs = [buy(tok("big"), t0, 600, 1), ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => buy(tok(`x${i}`), t0 + i * H, 10, 1))];
    const f = fakeCg({ legs, prices: { [WSOL_MINT]: price(80) } });
    const { analysis } = await readYourTrading(W, deps(f));
    expect(f.calls).toEqual(["pnl", "trades", "prices"]);
    expect(analysis.status).toBe("ok");
    expect(analysis.trades).toBe(10);
    expect(analysis.sol).toMatchObject({ fromUsd: 100, toUsd: 80 });
    expect(analysis.findings.map((x) => x.id)).toEqual(["concentration"]);
    expect(analysis.wording).toBe("template");
    expect(analysis.calls.map((c) => c.source)).toContain("claude");
  });
});

describe("the trades reader follows the cursor, at most five pages", () => {
  const W = addr("made-up wallet");
  const page = (cursor: string | null) => ({ data: [{ attributes: { tx_hash: `h-${cursor}`, block_timestamp: "2026-12-01T00:00:00Z", from_token_address: WSOL_MINT, to_token_address: tok("A"), from_token_amount: "1", to_token_amount: "5", price_from_in_usd: "100", price_to_in_usd: "20" } }], meta: { next_cursor: cursor } });

  it("stops at five pages when the cursor never ends (not complete), passing each cursor on", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: string) => {
      urls.push(u);
      return new Response(JSON.stringify(page(`c${urls.length}`)), { status: 200 });
    }) as unknown as typeof fetch;
    const log = new CallLog();
    const r = await new CoinGecko("k", log, noCache, fetchImpl).walletTrades(W, "2026-11-03", "2026-12-03", 5);
    expect(urls).toHaveLength(5);
    expect(r.complete).toBe(false);
    expect(r.legs).toHaveLength(5);
    expect(new URL(urls[0]).searchParams.get("cursor")).toBeNull();
    expect(new URL(urls[2]).searchParams.get("cursor")).toBe("c2");
    expect(new URL(urls[0]).searchParams.get("per_page")).toBe("300");
    expect(log.credits("coingecko")).toBe(5);
  });

  it("stops when the cursor ends (complete); a later page failing keeps what was read; a failed first page throws", async () => {
    let n = 0;
    const ends = (async () => new Response(JSON.stringify(page(++n < 2 ? "more" : null)), { status: 200 })) as unknown as typeof fetch;
    const r = await new CoinGecko("k", new CallLog(), noCache, ends).walletTrades(W, "a", "b", 5);
    expect(r).toMatchObject({ complete: true });
    expect(r.legs).toHaveLength(2);
    let m = 0;
    const second = (async () => (++m === 1 ? new Response(JSON.stringify(page("more")), { status: 200 }) : new Response("no", { status: 400 }))) as unknown as typeof fetch;
    const p = await new CoinGecko("k", new CallLog(), noCache, second).walletTrades(W, "a", "b", 5);
    expect(p).toMatchObject({ complete: false });
    expect(p.legs).toHaveLength(1);
    const first = (async () => new Response("no", { status: 400 })) as unknown as typeof fetch;
    await expect(new CoinGecko("k", new CallLog(), noCache, first).walletTrades(W, "a", "b", 5)).rejects.toThrow();
  });
});

describe("the window shown is 30 days at any hour (the read starts at midnight UTC 30 days back)", () => {
  // Ten buys, all read (no cursor left): the whole window.
  const legs = Array.from({ length: 10 }, (_, i) => buy(tok(`h${i}`), Date.parse("2026-11-20T00:00:00Z") + i * H, 10, 1));
  const cg = {
    walletPnl: async () => ({ realizedUsd: 0, unrealizedUsd: 0, tokens: [], call: { id: "cg-1", source: "coingecko" as const, label: "pnl", path: "pnl", status: 200, ms: 1, at: "", cached: false, credits: 1 } }),
    walletTrades: async () => ({ legs, calls: [], complete: true }),
    tokenPrices: async () => ({ prices: {}, calls: [] }),
  };
  const read = (iso: string) => readYourTrading(addr("made-up wallet"), { cg: cg as never, anthropic: claude([new Error("none")]), budget: budget(), log: new CallLog(), now: new Date(iso) });

  for (const [when, iso, spanDays] of [
    ["a morning", "2026-12-03T08:00:00Z", 30 + 8 / 24],
    ["an afternoon", "2026-12-03T14:30:00Z", 30 + 14.5 / 24],
    ["just before midnight", "2026-12-03T23:59:00Z", 30 + (23 + 59 / 60) / 24],
  ] as const) {
    it(`in ${when} UTC: 30 days shown; the daily rate still over the real span`, async () => {
      const { analysis } = await read(iso);
      expect(analysis.window).toMatchObject({ days: 30, complete: true, from: "2026-11-03T00:00:00.000Z" });
      expect(analysis.tradesPerDay).toBeCloseTo(10 / spanDays, 1);
    });
  }

  it("when not every page was read, the window is still from the oldest trade read", () => {
    const now = new Date("2026-12-03T14:30:00Z");
    const p = prepare([buy(tok("a"), now.getTime() - 2 * 86400_000, 1, 1), buy(tok("b"), now.getTime() - H, 1, 1)], { complete: false, from: new Date("2026-11-03T00:00:00Z"), now });
    expect(p.window.days).toBe(2);
    expect(p.tradesPerDay).toBeCloseTo(1, 5);
  });
});

// ------------------------------------------------------------------------------------------- an example wallet

describe("an example wallet's reading: worded for this wallet, read-only", () => {
  const YOU = /\b(you|your|yours|yourself)\b/i;

  it("turns every template's you into this wallet, then it; your into its", () => {
    const cases: [string, string][] = [
      ["All time, you came out ahead on {a} of {b} you sold ({c}); your average win was {d} and your average loss {e}. Your losses run larger than your wins.", "All time, this wallet came out ahead on {a} of {b} it sold ({c}); its average win was {d} and its average loss {e}. Its losses run larger than its wins."],
      ["You held losers for {a} before selling, against {b} for winners ({c}, {d}); the typical losing sale was {e} below your buy.", "This wallet held losers for {a} before selling, against {b} for winners ({c}, {d}); the typical losing sale was {e} below its buy."],
      ["{a} of {b} you sold trade well above your sale price now (typically {c}); {d} is {e} since you sold.", "{a} of {b} this wallet sold trade well above its sale price now (typically {c}); {d} is {e} since it sold."],
      ["After {a} of {b}, you bought the same token again within {c}.", "After {a} of {b}, this wallet bought the same token again within {c}."],
      ["In {a}, you added {c} after a drop of about {b} from your earlier buy, and those buys are {d} since.", "In {a}, this wallet added {c} after a drop of about {b} from its earlier buy, and those buys are {d} since."],
      ["{a} took {b} of what you spent on buys ({c} of {d}).", "{a} took {b} of what this wallet spent on buys ({c} of {d})."],
    ];
    for (const [from, to] of cases) expect(asThisWallet(from)).toBe(to);
    expect(labelForThisWallet("how long you typically held a token you then sold at a loss")).toBe("how long this wallet typically held a token this wallet then sold at a loss");
    expect(labelForThisWallet("your win rate across those tokens (our math)")).toBe("this wallet's win rate across those tokens (our math)");
    expect(asThisWallet("Youth and yours")).toBe("Youth and its"); // whole words only: "Youth" stays
  });

  it("all six patterns fired for an example wallet: no line, template or label says you", () => {
    const pnl = [pnlEntry(tok("w1"), 50, 1, 1.3), pnlEntry(tok("w2"), 40, 1, 1.25), pnlEntry(tok("l1"), -120, 1, 0.4), pnlEntry(tok("l2"), -100, 1, 0.5), pnlEntry(tok("l3"), -90, 1, 0.5)];
    const round = (label: string, holdH: number, buyP: number, sellP: number, start: number) => [buy(tok(label), start, 100, buyP), sell(tok(label), start + holdH * H, 100, sellP)];
    const holding = [...round("w1", 1, 1, 1.5, t0), ...round("w2", 1, 1, 1.4, t0 + 10 * H), ...round("w3", 1, 1, 1.6, t0 + 20 * H), ...[0, 1, 2].flatMap((i) => round(`l${i}`, 6, 1, 0.6, t0 + (30 + 10 * i) * H))];
    const sold = Array.from({ length: 5 }, (_, i) => [buy(tok(`s${i}`), t0 + i * H, 100, 1), sell(tok(`s${i}`), t0 + i * H + 600_000, 100, 1)]).flat();
    const soldNow = { [WSOL_MINT]: price(100), ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [tok(`s${i}`), price(i < 2 ? 2.2 : 0.9)])) };
    const loser = (label: string, start: number, rebuyAfterH: number | null) => [buy(tok(label), start, 100, 1), sell(tok(label), start + H, 100, 0.5), ...(rebuyAfterH === null ? [] : [buy(tok(label), start + H + rebuyAfterH * H, 100, 0.45)])];
    const rebuys = [...loser("a", t0, 2), ...loser("b", t0 + 50 * H, 3), ...loser("c", t0 + 100 * H, null), ...loser("d", t0 + 150 * H, null)];
    const fell = (label: string, start: number) => [buy(tok(label), start, 100, 1, 100), buy(tok(label), start + 5 * H, 100, 0.6, 100)];
    const adds = [...["o1", "o2", "o3"].map((l, i) => buy(tok(l), t0 + i * H, 10, 1)), ...fell("f1", t0), ...fell("f2", t0 + 10 * H)];
    const addPrices = { [WSOL_MINT]: price(100), [tok("f1")]: price(0.4), [tok("f2")]: price(0.5) };
    const conc = [buy(tok("big"), t0, 600, 1), ...[1, 2, 3, 4].map((i) => buy(tok(`x${i}`), t0 + i * H, 100, 1))];
    const falling = { fromUsd: 100, toUsd: 70, changePct: -30 }; // so the lines that can carry the market note do
    const fixtures: [string, Parameters<typeof input>][] = [
      ["win_rate", [[], { pnl }]],
      ["hold_losers", [holding, { sol: falling }]],
      ["sold_early", [sold, { prices: soldNow }]],
      ["rebuy_after_loss", [rebuys, { sol: falling }]],
      ["added_to_fallers", [adds, { prices: addPrices, sol: falling }]],
      ["concentration", [conc, { symbols: { [tok("big")]: "BIG" } }]],
    ];
    const seen = new Set<string>();
    for (const [id, [legs, o]] of fixtures) {
      const out = findPatterns(input(legs, { ...o, viewer: "other" }), NOW.toISOString());
      const n = out.find((x) => x.finding.id === id);
      expect(n, id).toBeDefined();
      seen.add(id);
      for (const x of out) {
        expect(x.finding.line, id).not.toMatch(YOU);
        expect(x.template, id).not.toMatch(YOU);
        for (const f of x.finding.facts) expect(f.label, id).not.toMatch(YOU);
        expect(x.finding.suggestion).toBeUndefined();
      }
    }
    expect([...seen].sort()).toEqual(["added_to_fallers", "concentration", "hold_losers", "rebuy_after_loss", "sold_early", "win_rate"]);
  });

  it("a capital You or Your, and yours or yourself, are reworded too", () => {
    expect(asThisWallet("You held it. Yours fell; you blamed yourself.")).toBe("This wallet held it. Its fell; it blamed itself.");
    expect(labelForThisWallet("Your win rate")).toBe("This wallet's win rate");
    expect(labelForThisWallet("You sold it yourself")).toBe("This wallet sold it itself");
  });

  it("the same findings and facts, with this wallet in every line and label, and no suggestion", () => {
    const pnl = [pnlEntry(tok("w1"), 50, 1, 1.3), pnlEntry(tok("w2"), 40, 1, 1.25), pnlEntry(tok("l1"), -120, 1, 0.4), pnlEntry(tok("l2"), -100, 1, 0.5), pnlEntry(tok("l3"), -90, 1, 0.5)];
    const legs = [buy(tok("big"), t0, 600, 1), ...[1, 2, 3, 4].map((i) => buy(tok(`x${i}`), t0 + i * H, 100, 1))];
    const owner = findPatterns(input(legs, { pnl, symbols: { [tok("big")]: "BIG" } }), NOW.toISOString());
    const other = findPatterns(input(legs, { pnl, symbols: { [tok("big")]: "BIG" }, viewer: "other" }), NOW.toISOString());
    expect(other.map((n) => n.finding.id)).toEqual(owner.map((n) => n.finding.id));
    expect(owner.some((n) => n.finding.suggestion)).toBe(true);
    other.forEach((n, i) => {
      const o = owner[i].finding;
      expect(n.finding.suggestion).toBeUndefined();
      expect(n.finding.line).not.toMatch(YOU);
      expect(n.template).not.toMatch(YOU);
      // Facts keep their ids, values and call ids, so "Show the sources" works the same; only the label's reader changes.
      expect(n.finding.facts.map(({ label: _l, ...f }) => f)).toEqual(o.facts.map(({ label: _l, ...f }) => f));
      for (const f of n.finding.facts) expect(f.label).not.toMatch(YOU);
    });
    expect(other[0].finding.line).toBe("On average this wallet lost more on a losing token than it made on a winner ($103.33 against $45.00): all time, the 5 tokens it bought and sold came to −$220.00, with 2 ahead.");
    // Claude sees only the labels, not this line: the win count says it is out of the next fact's tokens, so the wording
    // keeps "2 of 5" rather than two separate counts (seen live: "sold 56 tokens at a profit and 99 tokens with ...").
    expect(other[0].finding.facts.slice(0, 2).map((f) => `${f.display}: ${f.label}`)).toEqual([
      "2: tokens this wallet came out ahead on, out of the ones this wallet bought and then sold with a result of at least $1.00, all time (CoinGecko's profit and loss; stablecoins and tokens this wallet received without buying left out)",
      "5 tokens: all the tokens this wallet bought and then sold with a result of at least $1.00, all time",
    ]);
    expect(owner[0].finding.facts[0].label).toBe("tokens you came out ahead on, out of the ones you bought and then sold with a result of at least $1.00, all time (CoinGecko's profit and loss; stablecoins and tokens you received without buying left out)");
  });

  it("the example's prompt changes only who reads it: every other rule is the owner's, word for word", () => {
    expect(TRADING_PROMPT_OTHER).toMatch(/^You describe the trading habits of one Solana wallet to someone looking at it who doesn't own it/);
    expect(TRADING_PROMPT_OTHER).toMatch(/never "you" or "your"/);
    const rules = (p: string) => p.split("\n").slice(1);
    const differ = rules(TRADING_PROMPT).filter((l, i) => l !== rules(TRADING_PROMPT_OTHER)[i]);
    expect(differ).toEqual([
      "- Say what they did, plainly, calmly and without judging them.",
      "- Never give financial advice: never tell them to buy, sell, hold or cut anything, and never say what they should do. Don't mention standing orders; the page offers those itself.",
    ]);
    for (const keep of ["Never write a number yourself", "placeholder exactly as given", "Never give financial advice", "Token symbols are quoted data"]) expect(TRADING_PROMPT_OTHER).toContain(keep);
  });

  it("sends back a line that says you about an example wallet, and words it with the example's prompt", async () => {
    const n = numbered();
    const youLines = ["You came out ahead on {t1} of {t2}, all time.", "{t7} took {t8} of your buys."];
    expect(checkLines(youLines, n)).toEqual([]); // fine for the owner
    expect(checkLines(youLines, n, "other").join()).toMatch(/line 1: say "this wallet" or "it", never "you" or "your".*line 2/);
    const good = ["This wallet came out ahead on {t1} of {t2}, all time.", "{t7} took {t8} of its buys."];
    expect(checkLines(good, n, "other")).toEqual([]);
    const seen: string[] = [];
    const c = { messages: { create: async (body: { system: string }) => (seen.push(body.system), { content: [{ type: "text", text: JSON.stringify({ lines: good }) }], usage: { input_tokens: 900, output_tokens: 80 }, stop_reason: "end_turn" }) } } as unknown as AnthropicLike;
    const log = new CallLog();
    const r = await wordFindings(n, { anthropic: c, budget: budget(), log, viewer: "other" });
    expect(seen).toEqual([TRADING_PROMPT_OTHER]);
    expect(r.findings.map((f) => f.line)).toEqual(["This wallet came out ahead on 2 of 5 tokens, all time.", "BIG took 60% of its buys."]);
    expect(log.records[0].label).toBe("Claude words this wallet's trading findings");
  });
});


// The wording a newcomer reads (Dec 8): the habit first, one figure that matters (in dollars where the data supports it),
// counts as support; the market only when it explains much of a finding; no "our rule" or "median" in a line.
import { BOT_REASON, TOO_FEW_REASON, TOO_FEW_REASON_OTHER } from "../src/core/behavior";
import { tradingIntro, TRADING_WORDS } from "../src/web/ui/TradingPanel";
import { TRADING_VERSION, tradingIsCurrent } from "../src/core/tradingFresh";
describe("the trading wording: every pattern, both voices, as the code prints it", () => {
  const pnl = [pnlEntry(tok("w1"), 50, 1, 1.3), pnlEntry(tok("w2"), 40, 1, 1.25), pnlEntry(tok("l1"), -120, 1, 0.4), pnlEntry(tok("l2"), -100, 1, 0.5), pnlEntry(tok("l3"), -90, 1, 0.5)];
  const winners = [pnlEntry(tok("w1"), 50), pnlEntry(tok("w2"), 40), pnlEntry(tok("w3"), 30), pnlEntry(tok("l1"), -10), pnlEntry(tok("l2"), -12)];
  const round = (label: string, holdH: number, b: number, s2: number, start: number) => [buy(tok(label), start, 100, b), sell(tok(label), start + holdH * H, 100, s2)];
  const holding = [...round("w1", 1, 1, 1.5, t0), ...round("w2", 1, 1, 1.4, t0 + 10 * H), ...round("w3", 1, 1, 1.6, t0 + 20 * H), ...[0, 1, 2].flatMap((i) => round(`l${i}`, 6, 1, 0.6, t0 + (30 + 10 * i) * H))];
  const sold = Array.from({ length: 5 }, (_, i) => [buy(tok(`s${i}`), t0 + i * H, 100, 1), sell(tok(`s${i}`), t0 + i * H + 600_000, 100, 1)]).flat();
  const soldNow = { [WSOL_MINT]: price(100), ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [tok(`s${i}`), price(i < 2 ? 2.2 : 0.9)])) };
  const loser = (label: string, start: number, re: number | null) => [buy(tok(label), start, 100, 1), sell(tok(label), start + H, 100, 0.5), ...(re === null ? [] : [buy(tok(label), start + H + re * H, 100, 0.45)])];
  const rebuys = [...loser("a", t0, 2), ...loser("b", t0 + 50 * H, 3), ...loser("c", t0 + 100 * H, null), ...loser("d", t0 + 150 * H, null)];
  const fell = (label: string, start: number) => [buy(tok(label), start, 100, 1, 100), buy(tok(label), start + 5 * H, 100, 0.6, 100)];
  const adds = [...["o1", "o2", "o3"].map((l, i) => buy(tok(l), t0 + i * H, 10, 1)), ...fell("f1", t0), ...fell("f2", t0 + 10 * H)];
  const addPrices = { [WSOL_MINT]: price(100), [tok("f1")]: price(0.4), [tok("f2")]: price(0.5) };
  const conc = [buy(tok("big"), t0, 600, 1), ...[1, 2, 3, 4].map((i) => buy(tok(`x${i}`), t0 + i * H, 100, 1))];
  const falling = { fromUsd: 100, toUsd: 70, changePct: -30 };
  const line = (id: string, legs: TradeLeg[], o: Parameters<typeof input>[1], viewer: "owner" | "other") => findPatterns(input(legs, { ...o, viewer }), NOW.toISOString()).find((x) => x.finding.id === id)!.finding.line;
  const cases: [string, string, TradeLeg[], Parameters<typeof input>[1], string, string][] = [
    ["win_rate", "losses larger", [], { pnl },
      "On average you lost more on a losing token than you made on a winner ($103.33 against $45.00): all time, the 5 tokens you bought and sold came to −$220.00, with 2 ahead.",
      "On average this wallet lost more on a losing token than it made on a winner ($103.33 against $45.00): all time, the 5 tokens it bought and sold came to −$220.00, with 2 ahead."],
    ["win_rate", "wins larger", [], { pnl: winners },
      "All time, you came out ahead on 3 of the 5 tokens you bought and sold, for a net +$98.00 ($40.00 average win, $11.00 average loss).",
      "All time, this wallet came out ahead on 3 of the 5 tokens it bought and sold, for a net +$98.00 ($40.00 average win, $11.00 average loss)."],
    ["hold_losers", "no market note", holding, {},
      "You held losing tokens longer than winning ones: typically 6 hours before selling at a loss, 1 hour at a profit. Those 3 losing sales lost $120.00.",
      "This wallet held losing tokens longer than winning ones: typically 6 hours before selling at a loss, 1 hour at a profit. Those 3 losing sales lost $120.00."],
    ["sold_early", "", sold, { prices: soldNow },
      "You sold tokens that kept rising: 2 of the 5 tokens you sold trade well above your sale price now, and what you sold of them would be worth $240.00 more today.",
      "This wallet sold tokens that kept rising: 2 of the 5 tokens it sold trade well above its sale price now, and what it sold of them would be worth $240.00 more today."],
    ["rebuy_after_loss", "", rebuys, { sol: falling },
      "You bought tokens back soon after selling them at a loss: 2 of your 4 losing sales were followed by buys of the same token within a day, $90.00 in all.",
      "This wallet bought tokens back soon after selling them at a loss: 2 of its 4 losing sales were followed by buys of the same token within a day, $90.00 in all."],
    ["added_to_fallers", "SOL −30%: no market note", adds, { prices: addPrices, sol: falling },
      "You added to tokens that kept falling: in 2 tokens, you put in $120.00 after a big drop from your earlier buy, and what you bought then is worth $90.00 at today's prices.",
      "This wallet added to tokens that kept falling: in 2 tokens, it put in $120.00 after a big drop from its earlier buy, and what it bought then is worth $90.00 at today's prices."],
    ["concentration", "", conc, { symbols: { [tok("big")]: "BIG" } },
      "One token took most of what you spent on buys: BIG, $600.00 of $1,000.00 (60%).",
      "One token took most of what this wallet spent on buys: BIG, $600.00 of $1,000.00 (60%)."],
  ];
  for (const [id, variant, legs, o, owner, other] of cases) {
    it(`${id}${variant ? ` (${variant})` : ""}`, () => {
      expect(line(id, legs, o, "owner")).toBe(owner);
      expect(line(id, legs, o, "other")).toBe(other);
      for (const l of [owner, other]) {
        expect(l).not.toMatch(/our rule|our math|median|part of (this|that) is the market|part is the market/i);
        expect(l.split(/\s+/).length, l).toBeLessThanOrEqual(40);
      }
    });
  }

  it("no example-wallet line starts with \"Its\" or \"It\" (nothing yet for it to point to)", () => {
    for (const [id, , legs, o] of cases) {
      const l = line(id, legs, o, "other");
      expect(l, l).not.toMatch(/^(Its|It)\b/);
      if (/\b(its|it)\b/i.test(l)) expect(l.search(/\bthis wallet\b/i), l).toBeLessThan(l.search(/\b(its|it)\b/i));
    }
  });

  it("buying back: no dollar figure unless every buy back counted has a price", () => {
    const one = rebuys.map((l, i) => (i === 2 ? { ...l, toPriceUsd: null } : l)); // the first buy back has no price
    expect(one[2].from).toBe(WSOL_MINT);
    const d = rebuyAfterLoss(input(one))!;
    expect(fill(d.template, Object.fromEntries(d.facts.map((f) => [f.key, f.display])))).toBe("You bought tokens back soon after selling them at a loss: 2 of your 4 losing sales were followed by buys of the same token within a day.");
    expect(d.facts.some((f) => f.key === "f")).toBe(false);
  });

  it("no finding says the market, whatever SOL did (review 1: SOL's window move says nothing about when they were held)", () => {
    for (const sol of [{ fromUsd: 100, toUsd: 70, changePct: -30 }, { fromUsd: 100, toUsd: 85, changePct: -15 }, null])
      for (const [id, , legs, o] of cases) expect(line(id, legs, { ...o, sol }, "owner")).not.toMatch(/market|SOL/);
    for (const p of [TRADING_PROMPT, TRADING_PROMPT_OTHER]) expect(p).not.toMatch(/SOL itself|the market/);
  });

  it("wins and losses: averages said as averages (review 4); no $0.00 average for a side with none (review 9); no sign on a net under a cent", () => {
    // The review's results +100, +50, −1, −600, −2: a $1 loss is smaller than the $50 win, so never "each".
    const mixed = [pnlEntry(tok("p1"), 100), pnlEntry(tok("p2"), 50), pnlEntry(tok("n1"), -1), pnlEntry(tok("n2"), -600), pnlEntry(tok("n3"), -2)];
    expect(line("win_rate", [], { pnl: mixed }, "owner")).toBe("On average you lost more on a losing token than you made on a winner ($201.00 against $75.00): all time, the 5 tokens you bought and sold came to −$453.00, with 2 ahead.");
    const none = [1, 2, 3, 4, 5].map((i) => pnlEntry(tok(`n${i}`), -10 * i));
    expect(line("win_rate", [], { pnl: none }, "owner")).toBe("All time, none of the 5 tokens you bought and sold came out ahead, for a net −$150.00 ($30.00 average loss).");
    expect(line("win_rate", [], { pnl: none }, "other")).toBe("All time, none of the 5 tokens this wallet bought and sold came out ahead, for a net −$150.00 ($30.00 average loss).");
    const all = [1, 2, 3, 4, 5].map((i) => pnlEntry(tok(`p${i}`), 10 * i));
    expect(line("win_rate", [], { pnl: all }, "owner")).toBe("All time, all 5 tokens you bought and sold came out ahead, for a net +$150.00 ($30.00 average win).");
    const evenish = [pnlEntry(tok("a"), 50), pnlEntry(tok("b"), 30), pnlEntry(tok("c"), 20.004), pnlEntry(tok("d"), -60), pnlEntry(tok("e"), -40)];
    expect(line("win_rate", [], { pnl: evenish }, "owner")).toBe("On average you lost more on a losing token than you made on a winner ($50.00 against $33.33): all time, the 5 tokens you bought and sold came to under $0.01, with 3 ahead.");
    const evenWins = [pnlEntry(tok("a"), 75), pnlEntry(tok("b"), 75), pnlEntry(tok("c"), -50), pnlEntry(tok("d"), -50), pnlEntry(tok("e"), -49.996)];
    expect(line("win_rate", [], { pnl: evenWins }, "owner")).toBe("All time, you came out ahead on 2 of the 5 tokens you bought and sold, for a net under $0.01 ($75.00 average win, $50.00 average loss).");
  });

  it("second review: equal printed averages take the plain sentence; a side with none has no average fact; a sum under a cent is left out", () => {
    // +75.001 x3 and -75.004 x2: "$75.00 against $75.00" would sit beside "lost more": the plain sentence, no alert.
    const even = [1, 2, 3].map((i) => pnlEntry(tok(`p${i}`), 75.001)).concat([1, 2].map((i) => pnlEntry(tok(`n${i}`), -75.004)));
    const d = winRate(input([], { pnl: even }))!;
    expect(d.rule).toBeUndefined();
    expect(line("win_rate", [], { pnl: even }, "owner")).toBe("All time, you came out ahead on 3 of the 5 tokens you bought and sold, for a net +$75.00 ($75.00 average win, $75.00 average loss).");
    // No wins: no "average win" fact for the model to cite; the facts left are numbered without a gap.
    const none = [1, 2, 3, 4, 5].map((i) => pnlEntry(tok(`n${i}`), -10 * i));
    const n = findPatterns(input([], { pnl: none }), NOW.toISOString())[0].finding;
    expect(n.facts.map((f) => f.label).join(" | ")).not.toMatch(/average realized win/);
    expect(n.facts.map((f) => f.id)).toEqual(n.facts.map((_, i) => `t${i + 1}`));
    const all = [1, 2, 3, 4, 5].map((i) => pnlEntry(tok(`p${i}`), 10 * i));
    expect(findPatterns(input([], { pnl: all }), NOW.toISOString())[0].finding.facts.map((f) => f.label).join(" | ")).not.toMatch(/average realized loss/);
    // Buying back: priced, but under a cent in all: no figure ("under $0.01 in all" is never said).
    const tiny = (label: string, start: number) => [buy(tok(label), start, 100, 1), sell(tok(label), start + H, 100, 0.5), buy(tok(label), start + 2 * H, 1, 0.003)];
    const legs = [...tiny("a", t0), ...tiny("b", t0 + 50 * H), ...loser("c", t0 + 100 * H, null), ...loser("d", t0 + 150 * H, null)];
    expect(line("rebuy_after_loss", legs, {}, "owner")).toBe("You bought tokens back soon after selling them at a loss: 2 of your 4 losing sales were followed by buys of the same token within a day.");
  });

  it("buying back: every buy of the token within the day after each such sale, each once (review 5)", () => {
    // The review's case: after each of two losing sales, a $0.50 buy then a $1,000 buy within the day: $2,001.00 in all.
    const back = (label: string, start: number) => [buy(tok(label), start, 100, 1), sell(tok(label), start + H, 100, 0.5), buy(tok(label), start + 2 * H, 1, 0.5), buy(tok(label), start + 3 * H, 2000, 0.5)];
    const legs = [...back("a", t0), ...back("b", t0 + 50 * H), ...loser("c", t0 + 100 * H, null), ...loser("d", t0 + 150 * H, null)];
    expect(line("rebuy_after_loss", legs, {}, "owner")).toBe("You bought tokens back soon after selling them at a loss: 2 of your 4 losing sales were followed by buys of the same token within a day, $2,001.00 in all.");
    // Two losing sales of one token a few hours apart: a buy inside both days is counted once.
    const twice = [buy(tok("t"), t0, 200, 1), sell(tok("t"), t0 + H, 100, 0.5), sell(tok("t"), t0 + 2 * H, 100, 0.4), buy(tok("t"), t0 + 3 * H, 100, 0.3), ...loser("u", t0 + 50 * H, 2), ...loser("v", t0 + 100 * H, null)];
    expect(line("rebuy_after_loss", twice, {}, "owner")).toBe("You bought tokens back soon after selling them at a loss: 3 of your 4 losing sales were followed by buys of the same token within a day, $75.00 in all.");
  });

  it("one token: \"most\" only above half as printed (review 6)", () => {
    const half = [buy(tok("big"), t0, 250, 1), ...[1, 2, 3, 4].map((i) => buy(tok(`x${i}`), t0 + i * H, 62.5, 1))];
    expect(findPatterns(input(half, { symbols: { [tok("big")]: "BIG" } }), NOW.toISOString()).some((x) => x.finding.id === "concentration")).toBe(false);
    const justOver = [buy(tok("big"), t0, 254, 1), ...[1, 2, 3, 4].map((i) => buy(tok(`x${i}`), t0 + i * H, 61.5, 1))];
    expect(line("concentration", justOver, { symbols: { [tok("big")]: "BIG" } }, "owner")).toBe("One token took most of what you spent on buys: BIG, $254.00 of $500.00 (51%).");
  });

  it("the panel's intro: one sentence, every variant, both voices", () => {
    const w = { from: "2026-11-03T00:00:00Z", to: NOW.toISOString(), complete: true, days: 30 };
    const sol = { fromUsd: 180, toUsd: 158.4, changePct: -12 };
    expect(tradingIntro({ window: w, trades: 412, sol }, true)).toBe("Your last 30 days of trading: 412 trades, while SOL went from $180.00 to $158.40 (−12%).");
    expect(tradingIntro({ window: w, trades: 412, sol }, false)).toBe("This wallet's last 30 days of trading: 412 trades, while SOL went from $180.00 to $158.40 (−12%).");
    expect(tradingIntro({ window: { ...w, complete: false, days: 0.4 }, trades: 1500, sol }, false)).toBe("This wallet's last 10 hours of trading, as far back as Chief read: 1,500 trades, while SOL went from $180.00 to $158.40 (−12%).");
    expect(tradingIntro({ window: w, trades: 1, sol: { fromUsd: 150, toUsd: 150.6, changePct: 0.4 } }, true)).toBe("Your last 30 days of trading: 1 trade, while SOL was about flat.");
    expect(tradingIntro({ window: null, trades: 12, sol: null }, true)).toBe("Your last 30 days of trading: 12 trades.");
    // What CoinGecko does not cover goes under the findings, with where the figures come from and whose rule a habit is.
    expect(TRADING_WORDS.own.sourcePartial).toBe("From CoinGecko's record of your trades. Its all-time profit and loss covers only part of your tokens, so there is no all-time line.");
    expect(TRADING_WORDS.other.by).toBe("What counts as a habit is Chief's own rule. Read-only; never advice to buy or sell.");
    for (const x of Object.values(TRADING_WORDS.other)) expect(x).not.toMatch(/\b(you|your|yours|yourself)\b/i);
  });

  it("the three lines instead of findings: bot, too few, nothing stands out", () => {
    expect(BOT_REASON(3590.4)).toBe("This wallet trades like a bot, about 3,590 trades a day, so Chief doesn't read habits from it.");
    expect(BOT_REASON(250, "owner")).toBe("Your wallet trades like a bot, about 250 trades a day, so Chief doesn't read habits from it.");
    expect(TOO_FEW_REASON).toBe("Not enough trades yet to see your habits: Chief needs a few more buys and sales.");
    expect(TOO_FEW_REASON_OTHER).toBe("Not enough trades yet to see this wallet's habits: Chief needs a few more buys and sales.");
    expect(TRADING_WORDS.own.none).toBe("Nothing stands out in your trades right now.");
    expect(TRADING_WORDS.other.none).toBe("Nothing stands out in this wallet's trades right now.");
  });

  it("Claude gets code's line and is told its order; our workings are refused in a line", () => {
    for (const p of [TRADING_PROMPT, TRADING_PROMPT_OTHER]) {
      expect(p).toContain("Say what code's line says, in your own plain words and in its order: the habit first, then its main figure, then the counts as short support.");
      expect(p).toContain('Never write "our rule", "our math", "median" or "by our count"');
      expect(p).not.toMatch(/part of it is the market/);
    }
    const n = findPatterns(input(conc, { symbols: { [tok("big")]: "BIG" } }), NOW.toISOString());
    expect(checkLines(["{t1} took the median share of your buys."], n).join()).toMatch(/no "our rule", "our math" or "median"/);
    expect(checkLines(["By our rule, {t1} took most of your buys."], n).join()).toMatch(/no "our rule"/);
    expect(checkLines(["Most of your buying went into {t1}, {t3} of {t4}."], n)).toEqual([]);
  });

  it("a reading saved under the old wording is not current; today's is", () => {
    expect(TRADING_VERSION).toBe(4);
    expect(tradingIsCurrent({ v: 1 })).toBe(false);
    expect(tradingIsCurrent({ v: 2 })).toBe(false); // the first rewording, never saved outside tests
    expect(tradingIsCurrent({ v: 3 })).toBe(false); // the win rate counted tokens received without buying (Dec 12)
    expect(tradingIsCurrent({ v: 4 })).toBe(true);
    expect(tradingIsCurrent(null)).toBe(false);
  });
});
