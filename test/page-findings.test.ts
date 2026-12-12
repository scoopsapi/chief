// The page's adapter to the agent's findings (src/web/findings.ts): what the first screen leads with, what Chief caught
// over time, and which holding rows may show a why line.
import { describe, expect, it } from "vitest";
import type { ChiefState, HoldingWhy, RunSummary } from "../src/core/types";
import { caughtOf, checkedOf, firstSentence, headlineOf, whyHasCause } from "../src/web/findings";
import { TRADING_VERSION } from "../src/core/tradingFresh";

const base: ChiefState = { wallet: "W", status: "idle", currentRun: null, lastRun: null, cards: [], memory: [], timeline: [], reclaimedLamports: 0, nextRunAt: null };
const iso = (hAgo: number) => new Date(Date.now() - hAgo * 3600_000).toISOString();
const why = (verdict: string, answer?: string): HoldingWhy => ({ mint: "M", at: iso(1), windowMinutes: 1440, changePct: 5, verdict, also: [], checked: [], callIds: [], ...(answer ? { basis: { evidence: {} as never, sol: null, isSol: false, answer } } : {}) });

describe("the headline findings", () => {
  it("leads with the agent's saved findings, strongest first, and says so once when there are none", () => {
    const items = [
      { id: "a", kind: "paid_vs_now", line: "It paid $15,350 for its CRCLx. It is worth $11,289 now (−26%).", usd: -4061 },
      { id: "b", kind: "habit", line: "It held losing tokens 15 hours, winners 3.3 hours.", usd: null },
    ];
    expect(headlineOf({ ...base, findings: { at: iso(1), items } } as ChiefState)).toEqual({ items, quiet: false, at: expect.any(String) });
    expect(headlineOf({ ...base, findings: { at: iso(1), items: [] } } as ChiefState)?.quiet).toBe(true);
  });

  it("falls back to the trading reading's habits, current wording only, and shows nothing when there is neither", () => {
    const trading = { v: TRADING_VERSION, at: iso(2), status: "ok" as const, window: null, trades: 10, tradesPerDay: 1, sol: null, findings: [{ id: "rebuy_after_loss" as const, line: "It bought back after 32 of its 37 losing sales.", facts: [] }], wording: "template" as const, calls: [] };
    expect(headlineOf({ ...base, trading })?.items.map((f) => f.line)).toEqual(["It bought back after 32 of its 37 losing sales."]);
    expect(headlineOf({ ...base, trading: { ...trading, v: TRADING_VERSION - 1 } })).toBeNull();
    expect(headlineOf({ ...base, trading: { ...trading, findings: [] } })).toBeNull(); // habits alone never claim "nothing stands out"
    expect(headlineOf(base)).toBeNull();
  });
});

describe("what Chief caught", () => {
  it("uses the agent's own list, newest first, at most three", () => {
    const caught = [1, 30, 5, 2].map((h) => ({ at: iso(h), line: `move ${h}` }));
    expect(caughtOf({ ...base, caught } as ChiefState, false).map((c) => c.line)).toEqual(["move 1", "move 2", "move 5"]);
  });

  it("falls back to the check-ins that woke on a sharp move, worded for someone else's wallet", () => {
    const ev: RunSummary = { id: "r2", wallet: "W", trigger: "event", event: { mint: "M", symbol: "MOSSY", changePct: 23, windowMinutes: 15 }, startedAt: iso(1), stage: "done", calls: [], blocks: [], cardIds: [], skipped: [], costUsd: 0, credits: { coingecko: 0, helius: 0 } };
    const s: ChiefState = {
      ...base,
      lastRun: ev,
      timeline: [
        { runId: "r1", at: iso(5), headline: "Watched 11 holdings · nothing needs you", cards: 0, trigger: "schedule" },
        { runId: "r2", at: iso(1), headline: "Looked into it · 1 thing needs you", cards: 1, trigger: "event" },
      ],
    };
    expect(caughtOf(s, false)).toEqual([{ at: s.timeline[1]!.at, line: "MOSSY +23% in 15 min: Looked into it · 1 thing needs this wallet's owner" }]);
    expect(caughtOf(base, false)).toEqual([]);
  });

  it("counts the check-ins and the earliest one", () => {
    const s = { ...base, timeline: [3, 9, 1].map((h, i) => ({ runId: `r${i}`, at: iso(h), headline: "", cards: 0, trigger: "schedule" as const })) };
    expect(checkedOf(s)).toEqual({ count: 3, since: s.timeline[1]!.at });
    expect(checkedOf(base)).toBeNull();
  });
});

describe("a holding's why line", () => {
  it("shows only when the look found a cause or a comparison", () => {
    expect(whyHasCause(why("One wallet sold $40,000, 61% of the pool's trading.", "one_wallet_sold"))).toBe(true);
    expect(whyHasCause(why("SpaceX itself moved: its other tokenized versions moved +5.9% too.", "same"))).toBe(true);
    expect(whyHasCause(why("It barely traded: only $1,978 changed hands.", "thin_trading"))).toBe(true);
    for (const code of ["no_clear_cause", "small", "market", "sol_market", "in_the_news", "moved_alone"]) expect(whyHasCause(why("Some words.", code))).toBe(false);
    // Without its basis, by its words.
    expect(whyHasCause(why("No clear cause found in what CoinGecko shows."))).toBe(false);
    expect(whyHasCause(why("A small move for one day: nothing in its trades, holders, news or sector stands out."))).toBe(false);
    expect(whyHasCause(why("Big sells outweighed big buys: $9,000 sold against $2,000 bought."))).toBe(true);
    expect(whyHasCause(undefined)).toBe(false);
  });

  it("opens with the reason in one sentence, keeping numbers whole", () => {
    expect(firstSentence("It barely traded: only $1,978 changed hands. So a few small trades were enough.")).toEqual({ lead: "It barely traded: only $1,978 changed hands.", rest: "So a few small trades were enough." });
    expect(firstSentence("SOL fell 0.4% and $1.5M left the pool.")).toEqual({ lead: "SOL fell 0.4% and $1.5M left the pool.", rest: "" });
  });
});

describe("the tokenized-stock card's other-issuer label", () => {
  it("reads as a name when one follows, and whole otherwise: never cut mid-word", async () => {
    const { otherName, isOurRule } = await import("../src/web/ui/CardParts");
    expect(otherName({ label: "other issuer: Ondo" })).toBe("Ondo");
    expect(otherName({ label: "also issued by Backed" })).toBe("Backed");
    expect(otherName({ label: "versions of SpaceX from other issuers that CoinGecko lists" })).toBe("Versions of SpaceX from other issuers that CoinGecko lists");
    expect(otherName({ label: "the cheapest version from another issuer that traded at least $1,000 in 24 hours" })).toBe("The cheapest version from another issuer that traded at least $1,000 in 24 hours");
    expect(isOurRule({ label: "our minimum for this card: a holding worth at least this", ours: true })).toBe(true);
    expect(isOurRule({ label: "this token's price against Apple's price on CoinGecko", ours: true })).toBe(false);
    expect(isOurRule({ label: "our minimum", ours: false })).toBe(false);
  });
});

describe("the market line, in plain words", () => {
  it("says the mood in a word and SOL against its usual level, nothing else", async () => {
    const { moodWord, solLevel } = await import("../src/web/ui/BriefPanel");
    expect(moodWord("Extreme Fear")).toBe("very fearful");
    expect(moodWord("Fear")).toBe("fearful");
    expect(moodWord("Neutral")).toBe("calm");
    expect(moodWord("Greed")).toBe("greedy");
    expect(moodWord("Extreme Greed")).toBe("very greedy");
    expect(moodWord("")).toBeNull();
    expect(solLevel("SOL below its 50-day average, +0.8% over 7 days; 40 of 61 tracked tokens up over 24h")).toBe("SOL is below its usual level.");
    expect(solLevel("SOL above its 20-day average")).toBe("SOL is above its usual level.");
    expect(solLevel("40 of 61 tracked tokens up over 24h")).toBeNull();
  });
});
