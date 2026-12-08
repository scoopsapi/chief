// Quoted text keeps its dollar signs: news headlines, CoinGecko insights and Bumpwise Traders' notes say what their writer
// wrote ("falls below $800"), while every other way a "$" could act stays shut (a ticker, "$$", "$&"), braces still go,
// and Claude's own lines are checked for digits exactly as before.
import { describe, expect, it } from "vitest";
import { cleanQuote, cleanText } from "../src/core/sanitize";
import { checkText, fill } from "../src/core/decide";
import { parseDesk } from "../src/core/bumpwise";
import { templateCard } from "../src/core/templates";
import type { Candidate } from "../src/core/types";

describe("quoted text keeps a dollar sign before a figure", () => {
  it("the Dec 8 headlines and desk note, as they were written", () => {
    expect(cleanQuote("Zcash price falls below $800 after 50% rally against Bitcoin despite $42.8M in ETF inflows")).toBe(
      "Zcash price falls below $800 after 50% rally against Bitcoin despite $42.8M in ETF inflows",
    );
    expect(cleanQuote("Solana Perps Faced $306M in Weekly Liquidations")).toBe("Solana Perps Faced $306M in Weekly Liquidations");
    expect(cleanQuote("The reclaim of $850 did not hold", 220)).toBe("The reclaim of $850 did not hold");
    // Before: the same text through cleanText, which still serves names, symbols and labels.
    expect(cleanText("The reclaim of $850 did not hold", 220)).toBe("The reclaim of 850 did not hold");
  });
  it("drops every other dollar sign, braces, markup and hidden characters, like cleanText", () => {
    expect(cleanQuote("$WIF to $1? {f1} <b>buy</b> $$ $& $' a​b")).toBe("WIF to $1? f1 buy & ' a b"); // "$&" and "$'" lose their sign
    expect(cleanQuote("＄800 fullwidth")).toBe("$800 fullwidth"); // NFKC first, as before
    expect(cleanText("$WIF")).toBe("WIF");
  });
  it("a quoted \"$1\" stays as written when code fills it in (fill's replacement is a function, not a pattern)", () => {
    const quote = cleanQuote('It is in the news: "$1 billion moved; $2 next" (Wire)', 120);
    expect(fill("{b3}", { b3: quote })).toBe("It is in the news: $1 billion moved; $2 next (Wire)");
    expect(fill("Why: {b3}", { b3: "$&$1" })).toBe("Why: $&$1");
  });
  it("Claude's own words are still refused with a digit, with or without a dollar sign", () => {
    const allowed = new Set(["b3"]);
    expect(checkText("It fell below $800.", allowed, "line 1", 200)).toHaveLength(1);
    expect(checkText("{b3}", allowed, "line 1", 200)).toEqual([]);
  });
  it("the desk's prose keeps figures in dollars; a ticker loses its sign", () => {
    const at = "2026-12-08T12:00:00Z";
    const d = parseDesk(
      {
        market: { at, label: "bear", fear_greed: 20, fear_greed_label: "Fear", why: "$SOL lost $130 support" },
        trades: [{ mint: "Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk", symbol: "$USELESS", name: "Breakout", closed_at: at, status: "Hit its stop", pnl_pct: -5, lesson: { failed: "The reclaim of $850 did not hold" } }],
      },
      Date.parse(at),
    );
    expect(d.market!.why).toBe("SOL lost $130 support");
    expect(d.notes["Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk"]).toMatchObject({ symbol: "USELESS", note: "The reclaim of $850 did not hold" });
  });
  it("a card's template lead keeps the prices of the move", () => {
    const c = {
      kind: "insight",
      subject: { mint: "M", symbol: "WIF" },
      facts: [],
      caseFile: { subject: { mint: "M", symbol: "WIF" }, trigger: { kind: "scheduled" }, sections: [{ id: "price", title: "The move", status: "ok", finding: "WIF (EKpQ…zcjm) moved -18% in 1 hour, from $0.1624 to $0.1332.", facts: [] }] },
    } as unknown as Candidate;
    expect(templateCard(c).body).toMatch(/^WIF \(EKpQ\.\.\.zcjm\) moved -18% in 1 hour, from \$0\.1624 to \$0\.1332\./); // NFKC, as before
  });
});
