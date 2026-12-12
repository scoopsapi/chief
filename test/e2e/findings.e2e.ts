// The headline findings and the "Chief caught this" strip, through the real Worker and agent: every look and check
// saves the wallet's strongest findings in state, worded for its owner; a check and a sharp move the watcher woke it for
// go on the strip; and an agent whose state was saved before either existed loads, and fills its strip from its runs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CaughtItem, ChiefState } from "../../src/core/types";
import { addr } from "../support/wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { World } from "./support/world";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const moves = (s: ChiefState) => (s.caught ?? []).filter((c): c is Extract<CaughtItem, { kind: "move" }> => c.kind === "move");
const checks = (s: ChiefState) => (s.caught ?? []).filter((c) => c.kind === "check");

describe("findings in state", () => {
  it("a look saves them; a check adds itself to the strip; so does a sharp move the watcher woke it for", async () => {
    world.solChange24hPct = 1;
    await chief.purgeCache();
    const key = await newKey();
    const tok = addr(`mint:findings-tok-${key.address}`);
    // 1.5 SOL ($210) and 1,000 TOK at $0.50 ($500): TOK is 70% of the wallet.
    world.setWallet(key.address, [{ label: "tok", mint: tok, amount: 1_000_000_000n, decimals: 6 }]);
    world.addMarket({ mint: tok, symbol: "TOK", priceUsd: 0.5, reserveUsd: 800_000, change24hPct: 2 });
    world.addInfo({ mint: tok, holders: 20_000, top10Pct: 20, mintAuthority: "no" });

    const { state: first } = await chief.signInAndFirstRun(key);
    expect(first.lastRun!.stage).toBe("done");
    expect(first.findings!.at).toBe(first.portfolio!.asOf);
    expect(first.findings!.items[0]).toMatchObject({ kind: "one_token", rule: 4, mint: tok, line: "70% of your wallet is one token: TOK ($500)." });
    expect(first.findings!.items[0].figures.every((f) => f.callIds.length > 0)).toBe(true);
    // The look sign-in schedules is the agent's own first check.
    expect(checks(first).map((c) => c.runId)).toEqual([first.lastRun!.id]);

    // One of its own checks: on the strip, with its line.
    const checked = await chief.tick(key.address);
    expect(checked.lastRun!.trigger).toBe("schedule");
    expect(checks(checked)[0]).toEqual({ kind: "check", at: checked.lastRun!.startedAt, runId: checked.lastRun!.id, headline: checked.lastRun!.headline, cards: checked.lastRun!.cardIds.length });
    expect(checks(checked).map((c) => c.runId)).toEqual([checked.lastRun!.id, first.lastRun!.id]);
    expect(checked.findings!.items[0].kind).toBe("one_token");

    // The watcher saw TOK rise 15% in 15 minutes: the run it woke goes on the strip with the move, its dollars and why.
    await chief.callAgent(key.address, "onMove", { mint: tok, symbol: "TOK", changePct: 15, windowMinutes: 15, fromUsd: 0.4348, toUsd: 0.5, at: new Date().toISOString() });
    const woke = await chief.waitForState(key.address, (s) => s.status === "idle" && s.lastRun?.trigger === "event");
    expect(woke.lastRun!.stage).toBe("done");
    const [m] = moves(woke);
    expect(m).toMatchObject({ kind: "move", runId: woke.lastRun!.id, mint: tok, symbol: "TOK", changePct: 15, windowMinutes: 15, usd: 65.22 });
    expect(typeof m.cause).toBe("boolean");
    expect(m.why === null || m.why.length > 0).toBe(true);
    expect(checks(woke)).toHaveLength(2); // the checks are kept

  });

  it("state saved before them loads: the next check writes both, and fills the strip from the runs it kept", async () => {
    await chief.purgeCache();
    const key = await newKey();
    const tok = addr(`mint:findings-old-${key.address}`);
    world.setWallet(key.address, [{ label: "tok", mint: tok, amount: 1_000_000_000n, decimals: 6 }]);
    world.addMarket({ mint: tok, symbol: "TOK", priceUsd: 0.5, reserveUsd: 800_000, change24hPct: 2 });
    const { state: first } = await chief.signInAndFirstRun(key);
    expect(first.lastRun!.stage).toBe("done");
    // As the live version before this one saved it: no findings, no strip. (Rewritten before any tick: a handle to the
    // agent would stop the harness from restarting it.)
    await chief.patchState(key.address, (s) => {
      const { findings: _f, caught: _c, ...old } = s;
      return old as ChiefState;
    });
    const before = await chief.state(key.address);
    expect(before.findings).toBeUndefined();
    expect(before.caught).toBeUndefined();
    const again = await chief.tick(key.address);
    expect(again.lastRun!.stage).toBe("done");
    expect(again.findings!.items[0].line).toBe("70% of your wallet is one token: TOK ($500).");
    expect(checks(again).map((c) => c.runId)).toEqual([again.lastRun!.id, first.lastRun!.id]);
  });

  it("the brief's housekeeping figure is the reclaim card's first SOL figure", async () => {
    await chief.purgeCache();
    const key = await newKey();
    const tok = addr(`mint:findings-rent-${key.address}`);
    world.setWallet(key.address, [
      { label: "tok", mint: tok, amount: 1_000_000_000n, decimals: 6 },
      ...Array.from({ length: 6 }, (_, i) => ({ label: `empty-${i}`, mint: addr(`mint:findings-empty-${i}-${key.address}`), amount: 0n, decimals: 6 })),
    ]);
    world.addMarket({ mint: tok, symbol: "TOK", priceUsd: 0.5, reserveUsd: 800_000, change24hPct: 2 });
    const { state } = await chief.signInAndFirstRun(key);
    const card = state.cards.find((c) => c.status === "open" && c.kind === "reclaim")!;
    const sol = card.facts.find((f) => f.unit === "sol")!;
    const fact = state.brief!.facts.find((f) => f.label.startsWith("SOL you can get back by closing empty token accounts"))!;
    expect(fact.value).toBeCloseTo(sol.value as number, 9);
    expect(fact.display).toBe(sol.display);
  });
});
