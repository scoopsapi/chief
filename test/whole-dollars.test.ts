// Big figures in card text read as whole dollars (Dec 12, live: "trades $9,713,580.47 a day against $98,542.98 of
// liquidity"), display only; and the card prompts ask Claude for plain words instead of trading jargon.
import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT, SYSTEM_PROMPT_OTHER } from "../src/core/decide";
import { wholeDollars } from "../src/core/detectors/format";
import type { Card } from "../src/core/types";
import { cardForDisplay } from "../src/web/ui/labels";

describe("wholeDollars", () => {
  it("drops the cents from $1,000 up, rounding to the nearest dollar", () => {
    expect(wholeDollars("trades $9,713,580.47 a day against $98,542.98 of liquidity")).toBe("trades $9,713,580 a day against $98,543 of liquidity");
    expect(wholeDollars("$1,793.66 and −$7,697.34, net")).toBe("$1,794 and −$7,697, net");
    expect(wholeDollars("$1,000.49")).toBe("$1,000");
    expect(wholeDollars("$999,999.50")).toBe("$1,000,000");
  });
  it("leaves figures under $1,000, whole figures and everything else as they are", () => {
    for (const t of ["$999.99 changed hands", "$0.50", "under $0.01", "$4,626 into tokens.", "worth $1,308.", "5,159%", "0.001558 SOL", "1,234.56 JUP", "$1,234."]) expect(wholeDollars(t)).toBe(t);
  });
});

describe("a card as the page shows it", () => {
  const at = "2026-12-12T20:58:15.865Z";
  const card: Card = {
    id: "c1",
    candidateId: "insight:m",
    kind: "insight",
    title: "BEAT fell sharply in a brand new market",
    body: "Its main pool trades $9,713,580.47 a day against $98,542.98 of liquidity.",
    facts: [
      { id: "f1", label: "traded on its main pool in 24 hours", value: 9713580.47, unit: "usd", display: "$9,713,580.47", callIds: ["cg-1"], asOf: at },
      { id: "f2", label: "biggest single buy", value: 912.56, unit: "usd", display: "$912.56", callIds: ["cg-1"], asOf: at },
    ],
    action: { type: "none" },
    severity: "low",
    status: "open",
    wording: "claude",
    caseFile: {
      subject: { mint: "m", symbol: "BEAT" },
      trigger: { kind: "move", changePct: -15, windowMinutes: 15, fromUsd: 0.001558, toUsd: 0.001331, at },
      sections: [{ id: "trades", title: "Recent trades", finding: "$36,100.60 sold, $28,403.27 bought.", facts: [{ id: "f3", label: "sold in these trades", value: 36100.6, unit: "usd", display: "$36,100.60", callIds: [], asOf: at }], status: "ok" }],
      summary: "Net selling of $7,697.34.",
    },
    createdAt: at,
    updatedAt: at,
  };

  it("shows whole dollars in the title, body, facts and case file, and leaves the values alone", () => {
    const d = cardForDisplay(card);
    expect(d.body).toBe("Its main pool trades $9,713,580 a day against $98,543 of liquidity.");
    expect(d.facts.map((f) => f.display)).toEqual(["$9,713,580", "$912.56"]);
    expect(d.facts.map((f) => f.value)).toEqual([9713580.47, 912.56]);
    expect(d.caseFile!.sections[0]!.finding).toBe("$36,101 sold, $28,403 bought.");
    expect(d.caseFile!.sections[0]!.facts[0]!.display).toBe("$36,101");
    expect(d.caseFile!.sections[0]!.facts[0]!.value).toBe(36100.6);
    expect(d.caseFile!.summary).toBe("Net selling of $7,697.");
    expect(d.caseFile!.trigger).toEqual(card.caseFile!.trigger);
    expect(d.id).toBe(card.id);
    expect(d.action).toBe(card.action);
    // The card itself is not changed.
    expect(card.facts[0]!.display).toBe("$9,713,580.47");
  });
  it("keeps every figure in the body findable as its fact", () => {
    const d = cardForDisplay(card);
    for (const f of d.facts.filter((x) => card.body.includes(card.facts.find((y) => y.id === x.id)!.display))) expect(d.body).toContain(f.display);
  });
});

describe("the card prompts' plain words", () => {
  it("both viewers' prompts ask for plain words instead of trading jargon", () => {
    for (const p of [SYSTEM_PROMPT, SYSTEM_PROMPT_OTHER]) {
      expect(p).toContain(`Never write "liquidity", "slippage", "price impact", "mint authority" or "delegate"`);
      expect(p).toContain(`say "the money in its market", "how far the price could move", "who can still create more of it" or "someone else can move these tokens"`);
    }
  });
});
