// Failures: a run that throws partway keeps the inbox; an outage at CoinGecko never turns a holding into "dust"; and the
// daily caps stop a run cleanly, before it spends anything. (Stuck runs and Run now's gaps: limits.e2e.ts.)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Card, ChiefState } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const open = (s: ChiefState, kind?: Card["kind"]) => s.cards.filter((c) => c.status === "open" && (!kind || c.kind === kind));
const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("a run that fails partway", () => {
  let chief: Chief;
  const world = new World();
  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(() => chief?.close());

  it("keeps the inbox when Solana can't be read, records the failure, and the next run recovers", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { state } = await chief.signInAndFirstRun(key);
    const cards = open(state).map((c) => c.id).sort();
    expect(cards).toHaveLength(3);
    // The Token-2022 half of the account read fails (after the classic half answered): the look cannot finish.
    const fail = ({ service, body }: { service: string; body: unknown }) =>
      service === "helius" && JSON.stringify(body).includes("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") ? json({ error: "upstream" }, 503) : undefined;
    world.overrides.push(fail);
    await chief.purgeCache();
    const failed = await chief.tick(key.address);
    world.overrides.splice(world.overrides.indexOf(fail), 1);
    expect(failed.lastRun).toMatchObject({ stage: "failed", error: "could not read the wallet's token accounts from Solana" });
    expect(failed.status).toBe("idle");
    expect(failed.currentRun).toBeNull();
    expect(open(failed).map((c) => c.id).sort()).toEqual(cards);
    expect(failed.timeline[0]).toMatchObject({ runId: failed.lastRun!.id, headline: "could not read the wallet's token accounts from Solana", cards: 0 });
    expect(failed.lastRun!.calls.some((c) => c.status === 503)).toBe(true);
    const recovered = await chief.tick(key.address);
    expect(recovered.lastRun!.stage).toBe("done");
    expect(open(recovered).length).toBe(3);
  });

  it("CoinGecko down: nothing is priced, so nothing is burned (unlooked tokens are never treated as unpriced dust)", async () => {
    const key = await newKey();
    const w = await standardWallet(world, key.address);
    const down = ({ service }: { service: string }) => (service === "coingecko" ? json({ status: { error_code: 500 } }, 500) : undefined);
    world.overrides.push(down);
    await chief.purgeCache();
    const { state } = await chief.signInAndFirstRun(key);
    world.overrides.splice(world.overrides.indexOf(down), 1);
    expect(state.lastRun!.stage).toBe("done");
    expect(state.lastRun!.skipped.map((s) => s.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/tokens not looked up/)]));
    const burns = open(state, "reclaim").flatMap((c) => (c.action.type === "close_accounts" ? c.action.accounts.filter((a) => a.amountRaw !== "0") : []));
    expect(burns).toEqual([]);
    expect(open(state, "exit")).toEqual([]); // no price: no exit card either
    const reclaim = open(state, "reclaim")[0].action;
    expect(reclaim.type === "close_accounts" ? reclaim.accounts.map((a) => a.account) : []).not.toContain(w.accounts.dust);
  });
});

describe("daily caps", () => {
  let chief: Chief;
  const world = new World();
  beforeAll(async () => {
    chief = await startChief(world); // its own Budget: the caps here must not leak into other suites
  });
  afterAll(() => chief?.close());

  it("the wallet's own Claude cap ($0.60 a day): plain wording, no Claude call, the run finishes", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie, state } = await chief.signInAndFirstRun(key);
    await chief.agentKv(key.address, `claude:${new Date().toISOString().slice(0, 10)}`, "0.6");
    await chief.post(`/api/cards/${open(state, "revoke")[0].id}/reject`, { reason: "wrong" }, cookie); // a change, so Claude would be asked
    const m = world.mark();
    const next = await chief.tick(key.address);
    expect(world.since(m, "claude")).toEqual([]);
    expect(next.lastRun!.stage).toBe("done");
    expect(next.lastRun!.skipped.map((s) => s.reason)).toContain("plain wording (budget)");
    expect(open(next).every((c) => c.wording === "template")).toBe(true);
    expect(next.lastRun!.calls.find((c) => c.source === "claude")).toMatchObject({ status: "skipped", note: "spending cap reached: plain wording instead" });
  });

  it("the global Claude cap ($25 a day): the same, for every wallet", async () => {
    const budget = await chief.budget();
    expect((await budget.usage()).claude_usd.cap).toBe(25);
    await budget.record("claude_usd", 25);
    const key = await newKey();
    await standardWallet(world, key.address);
    const m = world.mark();
    const { state } = await chief.signInAndFirstRun(key);
    expect(world.since(m, "claude")).toEqual([]);
    expect(state.lastRun!.stage).toBe("done");
    expect(open(state).length).toBe(3);
    expect(open(state).every((c) => c.wording === "template")).toBe(true);
  });

  for (const [kind, name] of [
    ["coingecko_credits", "CoinGecko"],
    ["helius_credits", "Helius"],
  ] as const) {
    it(`the daily ${name} limit: the run stops before any outside call, says why, and keeps the inbox`, async () => {
      const own = await startChief(new World()); // a fresh Budget for each limit
      try {
        const key = await newKey();
        await standardWallet(own.world, key.address);
        const { state } = await own.signInAndFirstRun(key);
        expect(open(state)).toHaveLength(3);
        const budget = await own.budget();
        await budget.record(kind, (await budget.usage())[kind].cap);
        const m = own.world.mark();
        const next = await own.tick(key.address);
        expect(own.world.since(m)).toEqual([]);
        expect(next.lastRun).toMatchObject({ stage: "failed", error: `paused until midnight UTC: the daily ${name} limit is used up` });
        expect(open(next).map((c) => c.id).sort()).toEqual(open(state).map((c) => c.id).sort());
        expect(next.status).toBe("idle");
      } finally {
        await own.close();
      }
    });
  }
});
