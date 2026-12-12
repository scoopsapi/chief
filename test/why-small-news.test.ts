// Dec 12: a headline is not the reason for a small move. Before, ZEC at +0.1% read "Nothing in its trades, holders or
// sector explains it, but it is in the news: ..." and SOL at +0.3% the same with another headline. Now a move under 3%
// whose case file leads with only the headline gets "A small move for one day." with the headline under it.
// A differential test against the rule as it was (answerAt at 2371002, copied below): over a broad generated set, the
// answer changes only for that case, and nothing changes at 3% or more, or for a small move led by anything else.
import { describe, expect, it } from "vitest";
import { answerAt, ASSET_MIN_PCT, judgeAgainst, movedWithMarket, WHY_VERSION, whyLead } from "../src/core/whyFresh";
import { judge, type Evidence, type UnreadPart } from "../src/core/verdict";
import type { WhyBasis } from "../src/core/types";
import { quietEvidence } from "./support/basis";

/** answerAt as it was before this change (whyFresh.ts at 2371002), word for word but for its name. */
const QUIET_CODES = new Set(["no_clear_cause", "in_the_news"]);
function answerAtBefore(own: number, b: Omit<WhyBasis, "answer">): string {
  const v = judge({ ...b.evidence, movePct: own }).verdicts;
  const { lead, rest } = whyLead(v);
  const main = lead.code;
  if (b.other) {
    const k = judgeAgainst(own, b.other.pct);
    if (k) return k;
  }
  const causes = rest.filter((x) => x.cause).map((x) => x.code);
  const quiet = QUIET_CODES.has(main) || (main === "thin_trading" && causes.every((c) => c === "sector_move"));
  const sol = b.isSol ? own : b.sol;
  const missing = new Set(b.evidence.unread ?? []);
  const read = (...parts: UnreadPart[]) => parts.every((p) => !missing.has(p));
  if (quiet && sol !== null && Math.abs(sol) >= ASSET_MIN_PCT) {
    if (b.isSol && read("trades")) return "sol_market";
    if (!b.isSol && movedWithMarket(own, sol) && read("info", "trades", "holders", "news", "sector", "liquidity", "coin", "comparison")) return "market";
  }
  if (Math.abs(own) < ASSET_MIN_PCT && main === "no_clear_cause" && read("trades", "holders", "news", "sector")) return "small";
  return main;
}

// A small seeded generator so failures reproduce.
let seed = 20261212;
const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const maybe = <T,>(p: number, f: () => T): T | null => (rand() < p ? f() : null);
const range = (lo: number, hi: number) => Math.round((lo + rand() * (hi - lo)) * 100) / 100;
const PARTS: UnreadPart[] = ["info", "trades", "holders", "news", "sector", "liquidity", "coin", "comparison"];

function evidence(): Evidence {
  const pool = maybe(0.8, () => pick([2_000, 40_000, 1_000_000, 30_000_000]));
  return quietEvidence({
    topSeller: maybe(0.4, () => ({ wallet: "W1", sharePct: range(0, 70), callIds: [], usd: range(0, 200_000) })),
    topBuyer: maybe(0.4, () => ({ wallet: "W2", sharePct: range(0, 70), callIds: [], usd: range(0, 200_000) })),
    bigSellsUsd: maybe(0.6, () => range(0, 100_000)),
    bigBuysUsd: maybe(0.6, () => range(0, 100_000)),
    windowVolumeUsd: maybe(0.7, () => range(0, 500_000)),
    poolUsd: pool,
    dayVolumeUsd: maybe(0.7, () => pick([0, 300, 900, 4_000, 60_000, 2_000_000])),
    tradesInWindow: maybe(0.8, () => pick([0, 1, 5, 200])),
    sector: maybe(0.4, () => ({ name: "S", changePct: range(-20, 20), tokens: 8, callIds: [] })),
    liquidityRemovedPct: maybe(0.3, () => range(0, 70)),
    news48h: pick([0, 0, 1, 3]),
    newsTop: maybe(0.5, () => ({ title: "A headline", source: "Wire" })),
    holdersChange24hPct: maybe(0.4, () => range(-15, 5)),
    ...(rand() < 0.3 ? { unread: PARTS.filter(() => rand() < 0.3) } : {}),
  });
}

function basis(): Omit<WhyBasis, "answer"> {
  const isSol = rand() < 0.1;
  const other = !isSol ? maybe(0.35, () => ({ kind: pick(["coin", "stock"] as const), pct: rand() < 0.5 ? range(-3, 3) : range(-25, 25) })) : null;
  return { evidence: evidence(), ...(other ? { other } : {}), sol: maybe(0.8, () => (rand() < 0.5 ? range(-3, 3) : range(-10, 10))), isSol };
}
/** Moves near and under 3% often, both ways, and exactly at the boundary sometimes. */
const ownMove = () => (rand() < 0.1 ? pick([-3, 3, -2.99, 2.99, 0]) : rand() < 0.5 ? range(-3, 3) : range(-30, 30));

describe("a headline at a small move is not its reason (WHY_VERSION 12)", () => {
  it("the version moved, so every saved why is looked at again under the new rule", () => {
    expect(WHY_VERSION).toBe(12);
  });

  it("differential over 40,000 generated cases: only a move under 3% led by the headline changes, to the small-move answer", () => {
    const counts = { big: 0, smallOther: 0, changed: 0 };
    for (let i = 0; i < 40_000; i++) {
      const own = ownMove();
      const b = basis();
      const before = answerAtBefore(own, b);
      const now = answerAt(own, b);
      const lead = whyLead(judge({ ...b.evidence, movePct: own }).verdicts).lead.code;
      const where = `case ${i}: own ${own}, before ${before}, lead ${lead}, ${JSON.stringify(b)}`;
      if (Math.abs(own) >= ASSET_MIN_PCT) {
        counts.big++;
        if (now !== before) throw new Error(`changed at 3% or more: ${now} — ${where}`);
      } else if (before !== "in_the_news") {
        counts.smallOther++;
        if (now !== before) throw new Error(`changed a small move not led by the headline: ${now} — ${where}`);
      } else {
        counts.changed++;
        // Before it was the headline line, so the case file led with it (no cause), and nothing above it answered.
        expect(lead, where).toBe("in_the_news");
        if (now !== "small_news") throw new Error(`expected small_news: ${now} — ${where}`);
      }
      if (now === "small_news") expect([before, lead, Math.abs(own) < ASSET_MIN_PCT], where).toEqual(["in_the_news", "in_the_news", true]);
    }
    // A broad set: each class well covered.
    expect(counts.big).toBeGreaterThan(10_000);
    expect(counts.smallOther).toBeGreaterThan(10_000);
    expect(counts.changed).toBeGreaterThan(1_000);
  });

  it("the replay: a small-move answer is given again only while the move stays under 3%", () => {
    const b = { evidence: quietEvidence({ newsTop: { title: "A headline", source: "Wire" }, news48h: 1 }), sol: -0.5, isSol: false };
    expect(answerAt(0.1, b)).toBe("small_news");
    expect(answerAt(-2.99, b)).toBe("small_news");
    expect(answerAt(3, b)).toBe("in_the_news");
    expect(answerAt(-4, b)).toBe("in_the_news");
  });
});
