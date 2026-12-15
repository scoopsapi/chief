// A card whose figures come from an earlier look says so on its face (CardView), in the same sentence its "Why?" footer
// uses, from one rule for how old they are (newestAsOf). Sample mode never shows it: its cards are from the current look.
import { describe, expect, it } from "vitest";
import { CARD_OLD_MS, dataAgeLine, newestAsOf } from "../src/web/ui/CardParts";
import { initialState, type Scenario } from "../src/web/mock/data";
import { MOCK_DEMO_WALLET, MOCK_SAMPLE_ADDRESS } from "../src/web/config";
import type { Fact } from "../src/core/types";

const H = 3600_000;
const fact = (asOf: string): Fact => ({ id: "f", label: "x", value: 1, unit: "usd", display: "$1.00", callIds: [], asOf });

describe("how old a card's figures are", () => {
  it("the newest fact decides, and the sentence is the footer's", () => {
    const now = Date.parse("2026-12-15T18:00:00Z");
    const facts = [fact("2026-12-14T12:00:00Z"), fact("2026-12-14T11:00:00Z")];
    expect(newestAsOf(facts)).toBe("2026-12-14T12:00:00Z");
    expect(newestAsOf([])).toBeNull();
    expect(dataAgeLine("2026-12-14T12:00:00Z", now)).toBe("Data from 30 h ago, from CoinGecko.");
    expect(dataAgeLine(new Date(now - 2000).toISOString(), now)).toBe("Data from just now, from CoinGecko.");
    // Past the 4-hourly looks, with room to spare.
    expect(CARD_OLD_MS).toBe(6 * H);
  });

  it("no sample card is old enough to say so, in any scenario with cards", () => {
    const wallets: [Scenario, string][] = [["demo", MOCK_DEMO_WALLET], ["dusty", MOCK_SAMPLE_ADDRESS.dusty], ["approval", MOCK_SAMPLE_ADDRESS.approval], ["decaying", MOCK_SAMPLE_ADDRESS.decaying]];
    for (const [s, w] of wallets) {
      const now = Date.now();
      const st = initialState(w, now);
      expect(st.cards.length, s).toBeGreaterThan(0);
      for (const c of st.cards) {
        const facts = [...c.facts, ...(c.caseFile?.sections.flatMap((x) => x.facts) ?? [])];
        const newest = newestAsOf(facts);
        expect(newest, `${s}: ${c.title}`).not.toBeNull();
        expect(now - Date.parse(newest!), `${s}: ${c.title}`).toBeLessThan(CARD_OLD_MS);
      }
    }
  });
});
