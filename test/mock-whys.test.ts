// Sample mode (?mock=1) answers "Why it moved" for every holding it lists, in every scenario: the page never asks the
// server there, so a holding without a saved answer would sit on "Looking into it…" for good. Each answer is today's
// rules' own (WHY_VERSION, and the answer answerAt gives at the holding's move), still fits the row beside it, cites
// only calls the sample run has, and agrees with what the sample says elsewhere about that token.
import { describe, expect, it } from "vitest";
import { cardsFor, emptyState, initialState, scenarioFor, scriptFor, type Scenario } from "../src/web/mock/data";
import { KELPY_MINT, MOSSY } from "../src/web/mock/features";
import { TRADES_PAGE, tradeFloor } from "../src/web/mock/whys";
import { formatUsd } from "../src/core/detectors/format";
import { MOCK_DEMO_WALLET, MOCK_SAMPLE_ADDRESS } from "../src/web/config";
import { answerAt, WHY_QUIET, WHY_VERSION, whyHasCause, whyHoldsNow, whyIsCurrent, whyIsSaved } from "../src/core/whyFresh";

// The scenarios whose page lists holdings (a pasted wallet starts from the empty state: see below).
const WALLETS: Partial<Record<Scenario, string>> = {
  demo: MOCK_DEMO_WALLET,
  dusty: MOCK_SAMPLE_ADDRESS.dusty,
  approval: MOCK_SAMPLE_ADDRESS.approval,
  decaying: MOCK_SAMPLE_ADDRESS.decaying,
};
const PASTED = "PastedMockWa11et1111111111111111111111111111";

describe("sample answers to Why it moved", () => {
  for (const [s, wallet] of Object.entries(WALLETS) as [Scenario, string][]) {
    it(`${s}: every listed holding has a current answer that fits its row`, () => {
      expect(scenarioFor(wallet)).toBe(s);
      const now = Date.now();
      const st = initialState(wallet, now);
      const rows = st.portfolio!.holdings;
      expect(rows.length).toBe(9);
      const calls = new Set(scriptFor(s).calls.map((c) => c.id));
      for (const h of rows) {
        const w = st.whys?.[h.mint];
        expect(w, h.symbol ?? h.mint).toBeDefined();
        expect(w!.v).toBe(WHY_VERSION);
        expect(whyIsCurrent(w)).toBe(true);
        expect(whyIsSaved(w, now)).toBe(true);
        expect(whyHoldsNow(w, h.change24hPct, now)).toBe(true);
        expect(w!.changePct).toBe(h.change24hPct);
        expect(w!.basis!.answer).toBe(answerAt(h.change24hPct!, w!.basis!));
        expect(w!.verdict.length).toBeGreaterThan(0);
        expect(w!.checked.map((c) => c.title)).toEqual(["Recent trades", "Holders", "News", "Its sector", "Liquidity"]);
        for (const id of w!.callIds) expect(calls.has(id), `${h.symbol} cites ${id}`).toBe(true);
      }
    });
  }

  it("a pasted wallet lists no holdings, so it has nothing to answer (store.ts starts it from the empty state)", () => {
    expect(scenarioFor(PASTED)).toBe("pasted");
    const st = emptyState(PASTED);
    expect(st.portfolio).toBeUndefined();
    expect(st.whys).toBeUndefined();
  });

  it("the trades line follows investigate.ts: the floor, trades that add up, and the 300-trade note", () => {
    const st = initialState(MOCK_DEMO_WALLET);
    for (const w of Object.values(st.whys!)) {
      const e = w.basis!.evidence;
      const dayVol = e.dayVolumeUsd!;
      const n = e.tradesInWindow!;
      const floor = tradeFloor(dayVol);
      const line = w.checked.find((c) => c.title === "Recent trades")!.finding;
      const counted = e.bigSellsUsd! + e.bigBuysUsd!;
      // The count, then the floor when the rule gives one.
      expect(line.startsWith(`${n} trade${n === 1 ? "" : "s"}${floor >= 1 ? ` over ${formatUsd(floor)}` : ""} on its main pool in the 24 hours before `), `${w.symbol}: ${line}`).toBe(true);
      // Every counted trade is over the floor, and they are part of the day's volume.
      expect(n * floor, w.symbol).toBeLessThanOrEqual(counted);
      expect(counted, w.symbol).toBeLessThanOrEqual(dayVol);
      expect(e.biggestSellUsd!, w.symbol).toBeGreaterThan(floor);
      expect(e.biggestBuyUsd!, w.symbol).toBeGreaterThan(floor);
      expect(e.biggestSellUsd!, w.symbol).toBeLessThanOrEqual(e.bigSellsUsd!);
      expect(e.biggestBuyUsd!, w.symbol).toBeLessThanOrEqual(e.bigBuysUsd!);
      expect(line.includes("did not reach the start of the window"), `${w.symbol}: the 300-trade note`).toBe(n >= TRADES_PAGE);
      // The saved basis is numbers only (bareEvidence), as why.ts saves it.
      expect([...e.tradeCallIds, ...e.moveCallIds, e.topBuyer?.wallet ?? "", e.topSeller?.wallet ?? ""].join("")).toBe("");
    }
  });

  it("agrees with the sample: MOSSY's one wallet, KELPY's draining market and top 10, quiet small moves", () => {
    const st = initialState(MOCK_DEMO_WALLET);
    const by = (sym: string) => Object.values(st.whys!).find((w) => w.symbol === sym)!;
    // MOSSY: the wallet, dollars and share "Chief caught this" and the findings line give.
    const caught = st.caught!.find((c) => c.kind === "move" && c.symbol === "MOSSY")!;
    const finding = st.findings!.items.find((f) => f.kind === "move_cause")!.line;
    const [, wallet, usd, share] = /one wallet \((\S+)\) bought (\$[\d,]+), (\d+%) of the trading on its main market/.exec(caught.kind === "move" ? caught.why! : "")!;
    expect(finding).toContain(`One wallet bought ${usd}, ${share} of the trading on its main market.`);
    const mossy = st.whys![MOSSY.mint]!;
    expect(mossy.verdict).toContain(`One wallet (${wallet}) bought ${usd}`);
    expect(mossy.verdict).toContain(`${share} of the trading on its main market in 24 hours`);
    // KELPY: the exit card's 46% of its market gone in 24 hours, and its top 10's 71%.
    const exit = cardsFor("demo", MOCK_DEMO_WALLET, Date.now()).find((c) => c.kind === "exit")!;
    const gone = exit.facts.find((f) => f.label.startsWith("money in its main market lost in 24 hours"))!.display;
    const top10 = exit.facts.find((f) => f.label === "held by the top 10 wallets")!.display;
    const kelpy = st.whys![KELPY_MINT]!;
    expect(kelpy.verdict).toBe(`Money was pulled out of its market: about ${gone} of the money in its main trading pool was removed in 24 hours`);
    expect(kelpy.checked.find((c) => c.title === "Holders")).toEqual({ title: "Holders", finding: `Top 10 hold ${top10}.`, status: "ok" });
    expect(kelpy.basis!.evidence.unread).toEqual(["holders"]);
    for (const sym of ["SOL", "JUP", "POPCAT", "TSLAx"]) {
      expect(by(sym).basis!.answer).toBe("small");
      expect(by(sym).verdict).toBe(WHY_QUIET);
      expect(whyHasCause(by(sym))).toBe(false);
    }
    expect(by("TSLAx").basis!.other?.kind).toBe("stock");
    expect(by("SOL").basis!.isSol).toBe(true);
    // No answer links anywhere: the only headline is the one MOSSY's sample case file carries.
    const all = Object.values(st.whys!).flatMap((w) => [w.verdict, ...w.also, ...w.checked.map((c) => c.finding)]);
    expect(all.join(" ")).not.toMatch(/https?:/);
    expect(all.filter((t) => t.startsWith("In the news:"))).toEqual(['In the news: "Mossy Coin adds a second Solana launchpad listing" (CoinGecko)']);
  });
});
