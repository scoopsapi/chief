// The page's adapter to the agent's findings (src/web/findings.ts): what the first screen leads with, what Chief caught
// over time, and which holding rows may show a why line.
import { describe, expect, it } from "vitest";
import type { ChiefState, HoldingWhy, RunSummary } from "../src/core/types";
import { briefLinesBeyond, caughtOf, checkedOf, checkKinds, firstSentence, headlineOf, whyHasCause, type CaughtItem, type Finding } from "../src/web/findings";
import type { Fact } from "../src/core/types";
import { TRADING_VERSION } from "../src/core/tradingFresh";

const base: ChiefState = { wallet: "W", status: "idle", currentRun: null, lastRun: null, cards: [], memory: [], timeline: [], reclaimedLamports: 0, nextRunAt: null };
const iso = (hAgo: number) => new Date(Date.now() - hAgo * 3600_000).toISOString();
const why = (verdict: string, answer?: string): HoldingWhy => ({ mint: "M", at: iso(1), windowMinutes: 1440, changePct: 5, verdict, also: [], checked: [], callIds: [], ...(answer ? { basis: { evidence: {} as never, sol: null, isSol: false, answer } } : {}) });

describe("the headline findings", () => {
  const f = (kind: Finding["kind"], line: string, rule: Finding["rule"] = 2): Finding => ({ kind, rule, line, figures: [], at: iso(1) });

  it("leads with the agent's saved findings, strongest first; one quiet item says nothing stands out, once", () => {
    const items = [f("paid_vs_now", "This wallet paid $15,351 for its CRCLx. It is worth $11,289 now (−26%)."), f("hold_losers", "It held losing tokens 15 hours, winners 3.3 hours.", 3)];
    expect(headlineOf({ ...base, findings: { at: iso(1), items } } as ChiefState)).toEqual({ items, quiet: false, at: expect.any(String) });
    const quiet = headlineOf({ ...base, findings: { at: iso(1), items: [f("quiet", "Nothing stands out in this wallet today. It holds $5,844, all in SOL.", 0)] } } as ChiefState);
    expect(quiet?.quiet).toBe(true);
    expect(quiet?.items[0]!.line).toBe("Nothing stands out in this wallet today. It holds $5,844, all in SOL.");
    expect(headlineOf({ ...base, findings: { at: iso(1), items: [] } } as ChiefState)).toBeNull();
  });

  it("falls back to the trading reading's habits, current wording only, and shows nothing when there is neither", () => {
    const trading = { v: TRADING_VERSION, at: iso(2), status: "ok" as const, window: null, trades: 10, tradesPerDay: 1, sol: null, findings: [{ id: "rebuy_after_loss" as const, line: "It bought back after 32 of its 37 losing sales.", facts: [] }], wording: "template" as const, calls: [] };
    expect(headlineOf({ ...base, trading })?.items.map((x) => [x.kind, x.line])).toEqual([["rebuy_after_loss", "It bought back after 32 of its 37 losing sales."]]);
    expect(headlineOf({ ...base, trading: { ...trading, v: TRADING_VERSION - 1 } })).toBeNull();
    expect(headlineOf({ ...base, trading: { ...trading, findings: [] } })).toBeNull(); // habits alone never claim "nothing stands out"
    expect(headlineOf(base)).toBeNull();
  });
});

describe("the brief under the headline (Dec 12: the demo said bob's fall twice)", () => {
  const BOB = "Bob1111111111111111111111111111111111111111";
  const bobLine = "bob fell 73% over the last day, costing this wallet $156.61. Holders are leaving: −22% holders in 24 hours.";
  const other = "New in this wallet: WIF.";
  const mover = (display: string, mint?: string, symbol = "bob"): Fact => ({ id: "b1", label: `what ${symbol} did, what that did to this wallet's holding, and why (our rules): a finished line, written by code`, value: display, unit: "text", display, callIds: [], asOf: iso(1), ours: true, ...(mint ? { mint } : {}) });
  const head = (kind: Finding["kind"], mint?: string) => ({ items: [{ kind, rule: 2 as const, line: "bob fell 73% over the last day, costing this wallet $157. Holders are leaving.", figures: [], at: iso(1), ...(mint ? { mint } : {}) }], quiet: false, at: iso(1) });

  it("leaves out a mover the headline tells (its move, or one the watcher caught), and keeps every other line", () => {
    const brief = { lines: [bobLine, other], facts: [mover(bobLine, BOB)] };
    expect(briefLinesBeyond(brief, head("move_cause", BOB))).toEqual([other]);
    expect(briefLinesBeyond(brief, head("caught_move", BOB))).toEqual([other]);
    // Another kind about the same token, another token, or no headline: the line stays.
    expect(briefLinesBeyond(brief, head("paid_vs_now", BOB))).toEqual([bobLine, other]);
    expect(briefLinesBeyond(brief, head("move_cause", "Other111111111111111111111111111111111111111"))).toEqual([bobLine, other]);
    expect(briefLinesBeyond(brief, null)).toEqual([bobLine, other]);
  });

  it("leaves nothing when the mover was the brief's only line (the page then shows no box), and matches a brief saved before facts named their token by its symbol", () => {
    expect(briefLinesBeyond({ lines: [bobLine], facts: [mover(bobLine, BOB)] }, head("move_cause", BOB))).toEqual([]);
    const saved = { lines: [bobLine, other], facts: [mover(bobLine)] };
    expect(briefLinesBeyond(saved, head("move_cause", BOB), [{ mint: BOB, symbol: "bob" }])).toEqual([other]);
    expect(briefLinesBeyond(saved, head("move_cause", BOB), [{ mint: BOB, symbol: "WIF" }])).toEqual([bobLine, other]);
  });
});

describe("what Chief caught", () => {
  it("shows the agent's caught moves, newest first, at most three, with a cause only when it found one; checks are not catches", () => {
    const move = (h: number, symbol: string, why: string | null, cause: boolean): CaughtItem => ({ kind: "move", at: iso(h), runId: `r${h}`, mint: "M", symbol, changePct: 14.2, windowMinutes: 15, usd: 80, why, cause });
    const caught: CaughtItem[] = [
      { kind: "check", at: iso(0.5), runId: "c1", headline: "Watched 11 holdings", cards: 0 },
      move(30, "WIF", null, false),
      move(1, "BONK", "big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes", true),
      move(5, "JUP", "no clear cause found", false),
      move(2, "POPCAT", null, false),
    ];
    expect(caughtOf({ ...base, caught } as ChiefState, false).map((c) => c.line)).toEqual([
      "BONK +14% in 15 min: Big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes",
      "POPCAT +14% in 15 min",
      "JUP +14% in 15 min",
    ]);
    expect(caughtOf({ ...base, caught: [caught[0]] } as ChiefState, false)).toEqual([]); // only checks: nothing caught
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
    expect(checkedOf(s)).toEqual({ count: 3, since: s.timeline[1]!.at, regular: 3, woke: 0, other: 0 });
    expect(checkedOf(base)).toBeNull();
    expect(checkKinds(checkedOf(s)!)).toBeNull();
  });

  it("splits the check-ins by what started them, adding up to the count (Dec 12, live: \"checked 4 times… woke 2 times\" beside \"1 regular check and 2 wake-ups\")", () => {
    const runs = (["event", "event", "schedule", "peek"] as const).map((trigger, i) => ({ runId: `r${i}`, at: iso(i + 1), headline: "", cards: 0, trigger }));
    const c = checkedOf({ ...base, timeline: runs })!;
    expect(c).toEqual({ count: 4, since: runs[3]!.at, regular: 1, woke: 2, other: 1 });
    expect(c.regular + c.woke + c.other).toBe(c.count);
    expect(checkKinds(c)).toBe("1 regular check, 2 wake-ups on a sharp move and 1 other look");
    expect(checkKinds({ count: 3, regular: 2, woke: 1, other: 0 })).toBe("2 regular checks and 1 wake-up on a sharp move");
    expect(checkKinds({ count: 2, regular: 0, woke: 1, other: 1 })).toBe("1 wake-up on a sharp move and 1 other look");
    expect(checkKinds({ count: 2, regular: 0, woke: 2, other: 0 })).toBeNull();
  });
});

describe("a holding's why line", () => {
  it("shows only when the look found a cause or a comparison (the answer sets why-shape.md publishes)", () => {
    for (const code of ["one_wallet_sold", "thin_trading", "young_pool", "holders_growing", "heavy_trading", "same", "apart", "beyond", "unmoved"]) expect(whyHasCause(why("Some words.", code)), code).toBe(true);
    for (const code of ["no_clear_cause", "small", "market", "sol_market", "in_the_news", "moved_alone", "sector_moved_more"]) expect(whyHasCause(why("Some words.", code)), code).toBe(false);
    // Without its basis, by its words.
    expect(whyHasCause(why("No clear cause found in what CoinGecko shows."))).toBe(false);
    expect(whyHasCause(why("Nothing stood out in its trades, holders, news or sector today."))).toBe(false);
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

describe("SOL sitting in empty accounts (Get SOL back, Clean up)", () => {
  it("reads each open clean-up card's first SOL figure (the total on newer cards), never a sum of cards", async () => {
    const { cleanupLamportsOf } = await import("../src/web/ui/cardMoney");
    const acct = (lamports: number) => ({ account: "A", mint: "M", program: "token" as const, amountRaw: "0", lamports });
    const card = (facts: { unit: string; value: number }[], accounts: number[]) => ({ facts, action: { type: "close_accounts", accounts: accounts.map(acct) } }) as never;
    // Newer cards: the total in every closable account first, then this transaction's batch.
    expect(cleanupLamportsOf([card([{ unit: "sol", value: 0.73 }, { unit: "sol", value: 0.0408 }], [2_039_280, 2_039_280])])).toBe(730_000_000);
    // Cards from before: the batch, as its accounts add up.
    expect(cleanupLamportsOf([card([{ unit: "sol", value: 0.0408 }], [2_039_280])])).toBe(40_800_000);
    // No SOL figure: its own accounts.
    expect(cleanupLamportsOf([card([], [2_039_280, 2_039_280])])).toBe(4_078_560);
    expect(cleanupLamportsOf([])).toBe(0);
  });
});

describe("an information card under the \"For information\" heading (Dec 12: crcl-4 said it twice)", () => {
  it("leaves out a kicker that only repeats the section's heading, and keeps one that says more", async () => {
    const { sameAsHeading } = await import("../src/web/ui/CardView");
    expect(sameAsHeading("For information", "For information")).toBe(true);
    expect(sameAsHeading("For your information", "For your information")).toBe(true);
    expect(sameAsHeading("For information", "For your information")).toBe(true); // the owner's own wallet, read-only
    expect(sameAsHeading("Worth a look", "For information")).toBe(false);
    expect(sameAsHeading("For information", undefined)).toBe(false); // a card with no heading over it keeps its kicker
  });
});
