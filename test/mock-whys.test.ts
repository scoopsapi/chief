// Sample mode (?mock=1) answers "Why it moved" for every holding it lists, in every scenario: the page never asks the
// server there, so a holding without a saved answer would sit on "Looking into it…" for good. Each answer is today's
// rules' own (WHY_VERSION, and the answer answerAt gives at the holding's move), still fits the row beside it, cites
// only calls the sample run has, and agrees with what the sample says elsewhere about that token.
import { describe, expect, it } from "vitest";
import { initialState, scenarioFor, scriptFor, type Scenario } from "../src/web/mock/data";
import { KELPY_MINT, MOSSY } from "../src/web/mock/features";
import { MOCK_DEMO_WALLET, MOCK_SAMPLE_ADDRESS } from "../src/web/config";
import { answerAt, WHY_QUIET, WHY_VERSION, whyHasCause, whyHoldsNow, whyIsCurrent, whyIsSaved } from "../src/core/whyFresh";

const WALLETS: Record<Scenario, string> = {
  demo: MOCK_DEMO_WALLET,
  dusty: MOCK_SAMPLE_ADDRESS.dusty,
  approval: MOCK_SAMPLE_ADDRESS.approval,
  decaying: MOCK_SAMPLE_ADDRESS.decaying,
  pasted: "PastedMockWa11et1111111111111111111111111111",
};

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

  it("agrees with the sample: MOSSY's one wallet, KELPY's draining market, quiet small moves", () => {
    const st = initialState(MOCK_DEMO_WALLET);
    const by = (sym: string) => Object.values(st.whys!).find((w) => w.symbol === sym)!;
    const mossy = st.whys![MOSSY.mint]!;
    expect(mossy.verdict).toContain("EkQu…ma5S");
    expect(mossy.verdict).toContain("$1,648");
    expect(mossy.verdict).toContain("58% of the trading on its main market");
    expect(st.whys![KELPY_MINT]!.verdict).toMatch(/^Money was pulled out of its market: about 46% /);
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
