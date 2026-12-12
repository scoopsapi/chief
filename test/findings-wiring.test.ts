// What the agent saves beside the findings: the look's parts topFindings reads (lookInput), and the "Chief caught
// this" strip (caughtMoveOf, caughtCheckOf, keepCaught). And state saved before either existed still reads.
import { describe, expect, it } from "vitest";
import { buildPortfolio, holdingRows } from "../src/core/portfolio";
import { caughtCheckOf, caughtMoveOf, CAUGHT_CHECKS, CAUGHT_MOVE_DAYS, CAUGHT_MOVES, compactLook, KEPT_HIDDEN, KEPT_ROWS, keepCaught, lookInput, topFindings } from "../src/core/topFinding";
import type { CaughtItem, ChiefState, Fact, HoldingRow } from "../src/core/types";
import { addr, market, OWNER, snapshot } from "./support/wallet";

const NOW = Date.parse("2026-12-12T09:00:00.000Z");
const fact = (label: string, value: string): Fact => ({ id: "f1", label, value, unit: "text", display: value, callIds: ["cg-1"], asOf: "x" });
const run = { id: "run-1", event: { mint: addr("bonk"), symbol: "BONK", changePct: 14.2, windowMinutes: 15 } };

describe("a sharp move the watcher caught", () => {
  it("the case file's first finding when it is a cause; its dollars at the look's price", () => {
    const c = caughtMoveOf(run, "2026-12-12T08:00:00.000Z", { facts: [fact("what we found (our rules)", "big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes")], reasonCodes: ["moved_up_14pct_15m", "big_buys_dominate"] }, 650);
    expect(c).toEqual({ kind: "move", at: "2026-12-12T08:00:00.000Z", runId: "run-1", mint: addr("bonk"), symbol: "BONK", changePct: 14.2, windowMinutes: 15, usd: 80.82, why: "big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes", cause: true });
  });
  it("a context line first: the first cause under it; nothing found: that line, cause false", () => {
    const ctx = caughtMoveOf(run, "t", { facts: [fact("what we found (our rules)", "it moved alone: the Meme sector moved +1% in 15 minutes"), fact("also behind the move (our rules)", "holders are leaving: −8% holders in 24 hours")], reasonCodes: ["moved_up_14pct_15m", "moved_alone", "holders_falling"] }, null)!;
    expect(ctx).toMatchObject({ why: "holders are leaving: −8% holders in 24 hours", cause: true, usd: null });
    const none = caughtMoveOf(run, "t", { facts: [fact("what we found (our rules)", "no clear cause found")], reasonCodes: ["moved_up_14pct_15m", "no_clear_cause"] }, 100)!;
    expect(none).toMatchObject({ why: "no clear cause found", cause: false });
    // A saved card keeps its facts but not its codes: judged by the words.
    expect(caughtMoveOf(run, "t", { facts: [fact("what we found (our rules)", "no clear cause found")] }, 100)).toMatchObject({ cause: false });
    expect(caughtMoveOf(run, "t", { facts: [fact("what we found (our rules)", "liquidity was pulled: about 60% of its main pool removed in 24 hours")] }, 100)).toMatchObject({ cause: true });
    // Today's words for context (Dec 12) and the older ones: neither is a cause.
    expect(caughtMoveOf(run, "t", { facts: [fact("what we found (our rules)", "tokens like it moved further: CoinGecko's Meme category fell 25% in 24 hours")] }, 100)).toMatchObject({ cause: false });
    expect(caughtMoveOf(run, "t", { facts: [fact("what we found (our rules)", "its sector moved further: the Meme sector fell 25% in 24 hours")] }, 100)).toMatchObject({ cause: false });
    expect(caughtMoveOf(run, "t", { facts: [fact("what we found (our rules)", "money was pulled out of its market: about 60% of the money in its main trading pool was removed in 24 hours")] }, 100)).toMatchObject({ cause: true });
    expect(caughtMoveOf(run, "t", undefined, 100)).toMatchObject({ why: null, cause: false });
    expect(caughtMoveOf({ id: "r" }, "t", undefined, 100)).toBeNull();
  });
});

describe("the strip's list", () => {
  const move = (n: number, daysAgo: number): CaughtItem => ({ kind: "move", at: new Date(NOW - daysAgo * 86400_000).toISOString(), runId: `m${n}`, mint: "M", symbol: "M", changePct: 12, windowMinutes: 15, usd: 1, why: null, cause: false });
  const check = (n: number, hoursAgo: number) => caughtCheckOf({ id: `c${n}`, startedAt: new Date(NOW - hoursAgo * 3600_000).toISOString(), headline: `check ${n}`, cardIds: ["a"] });
  it("newest first: moves of the last week (five at most), the three latest checks, one item per run", () => {
    const list = keepCaught([], [...Array.from({ length: 7 }, (_, i) => move(i, i * 0.5)), move(99, CAUGHT_MOVE_DAYS + 1), ...Array.from({ length: 5 }, (_, i) => check(i, i * 4))], NOW);
    expect(list.filter((c) => c.kind === "move")).toHaveLength(CAUGHT_MOVES);
    expect(list.filter((c) => c.kind === "check").map((c) => c.runId)).toEqual(["c0", "c1", "c2"].slice(0, CAUGHT_CHECKS));
    expect(list.map((c) => c.runId)).not.toContain("m99");
    expect([...list].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))).toEqual(list);
    expect(keepCaught(list, [check(0, 0)], NOW)).toEqual(list);
  });
  it("a check carries its line and its open cards", () => {
    expect(check(1, 1)).toEqual({ kind: "check", at: new Date(NOW - 3600_000).toISOString(), runId: "c1", headline: "check 1", cards: 1 });
  });
});

describe("a look's parts for the findings", () => {
  it("counts the empty accounts the reclaim card would close: an empty wrapped SOL account yes; frozen or closable only by another, no", () => {
    const tok = addr("tok");
    const s = snapshot(
      [
        { label: "held", mint: tok, amount: 5_000_000n },
        { label: "e1", mint: addr("e1"), amount: 0n, lamports: 2_039_280 },
        { label: "e2", mint: addr("e2"), amount: 0n, lamports: 2_039_280 },
        { label: "frozen", mint: addr("e3"), amount: 0n, lamports: 2_039_280, state: "frozen" },
        { label: "wsol", mint: "So11111111111111111111111111111111111111112", amount: 0n, lamports: 2_039_280, native: true },
        { label: "theirs", mint: addr("e4"), amount: 0n, lamports: 2_039_280, closeAuthority: addr("someone-else") },
      ],
      { markets: [market(tok, "TOK", 2, 100_000)] },
    );
    const rows = holdingRows(s);
    const parts = lookInput(s, rows, buildPortfolio(s));
    expect(parts.emptyAccounts).toEqual({ count: 3, lamports: 3 * 2_039_280 });
    expect(parts.rows).toBe(rows);
    expect(topFindings({ ...parts, at: s.asOf, viewer: "owner" }).length).toBeGreaterThan(0);
  });
});

describe("what the agent keeps of a look", () => {
  it("a huge wallet: the largest holdings and hidden ones, and only their bought amounts and call ids; the total kept", () => {
    const r = (i: number, value: number): HoldingRow => ({ mint: `m${i}`, symbol: `T${i}`, name: null, amount: value, priceUsd: 1, valueUsd: value, change24hPct: 0, avgBuyUsd: null, vsBuyPct: null });
    const rows = Array.from({ length: 2000 }, (_, i) => r(i, i + 1));
    const hidden = Array.from({ length: 500 }, (_, i) => r(5000 + i, i + 1));
    const look = {
      portfolio: { asOf: "t", valueUsd: 123, change24hPct: null, holdings: [], more: { count: 0, valueUsd: 0 }, unpriced: 0, hidden, callIds: [] },
      rows: [...rows, ...hidden],
      callIds: { pnl: "cg-1", markets: Object.fromEntries([...rows, ...hidden].map((x) => [x.mint, "cg-2"])), prices: [], accounts: [], solUsd: null },
      bought: Object.fromEntries(rows.map((x) => [x.mint, { boughtAmount: 1, soldAmount: 0, sells: 0 }])),
    };
    const c = compactLook(look);
    expect(c.portfolio.hidden).toHaveLength(KEPT_HIDDEN);
    expect(c.portfolio.hidden![0].valueUsd).toBe(500);
    expect(c.rows).toHaveLength(KEPT_ROWS + KEPT_HIDDEN);
    expect(c.rows[0].valueUsd).toBe(2000);
    expect(Object.keys(c.bought!)).toHaveLength(KEPT_ROWS);
    expect(Object.keys(c.callIds.markets)).toHaveLength(KEPT_ROWS + KEPT_HIDDEN);
    expect(c.portfolio.valueUsd).toBe(123);
    expect(JSON.stringify(c).length).toBeLessThan(200_000);
    expect(topFindings({ ...c, at: "2026-12-12T09:00:00.000Z", viewer: "other" }).length).toBeGreaterThan(0);
  });
});

describe("state saved before the findings", () => {
  it("still reads: no findings and no strip are simply absent", () => {
    const old = JSON.parse('{"wallet":"' + OWNER + '","status":"idle","currentRun":null,"lastRun":null,"cards":[],"memory":[],"timeline":[],"reclaimedLamports":0,"nextRunAt":null}') as ChiefState;
    expect(old.findings ?? null).toBeNull();
    expect(keepCaught(old.caught ?? [], [], NOW)).toEqual([]);
  });
});
