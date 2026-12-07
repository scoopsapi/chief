// Limits on runs: a run stuck "running" (the object died partway) is cleared after 3 minutes, and Run now keeps its
// gaps for the owner (30 s) and for everyone else (2 min). The runtime's clock can't be moved, so the tests write the
// times into the agent's stored state instead (TEST-ONLY levers in support/harness.ts). Each test uses its own agent,
// so they run side by side.
import { afterAll, beforeAll, describe, it } from "vitest";
import type { Card, ChiefState, RunSummary } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const open = (s: ChiefState, kind?: Card["kind"]) => s.cards.filter((c) => c.status === "open" && (!kind || c.kind === kind));

describe.concurrent("a run stuck as running", () => {
  let chief: Chief;
  const world = new World();
  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(() => chief?.close());

  /** The state an object leaves behind when it dies mid-run: status running, a current run that never ended. */
  const stuck = (s: ChiefState, startedMsAgo: number, lastRunMsAgo = 600_000): ChiefState => {
    const startedAt = new Date(Date.now() - startedMsAgo).toISOString();
    const run: RunSummary = { ...s.lastRun!, id: `stuck-${startedMsAgo}`, startedAt, stage: "look", finishedAt: undefined, calls: [], blocks: [], cardIds: [], headline: undefined };
    return { ...s, status: "running", currentRun: run, inFlight: [{ id: "hel-1", source: "helius", label: "your token accounts", path: "getTokenAccountsByOwner", startedAt }], lastRun: { ...s.lastRun!, startedAt: new Date(Date.now() - lastRunMsAgo).toISOString() } };
  };

  it("is left alone under 3 minutes, cleared after; Run now works again and the inbox survives", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie, state } = await chief.signInAndFirstRun(key);
    const cards = open(state).map((c) => c.id).sort();

    await chief.patchState(key.address, (s) => stuck(s, 60_000));
    const young = await chief.post<{ started: boolean; reason: string }>("/api/agent/run-now", {}, cookie);
    expect(young.body).toMatchObject({ started: false, reason: "a run is already under way" });
    expect((await chief.state(key.address)).status).toBe("running");

    await chief.patchState(key.address, (s) => stuck(s, 3 * 60_000 + 5_000));
    const ws = await chief.socket(key.address, cookie);
    const r = await chief.post<{ started: boolean; runId: string }>("/api/agent/run-now", {}, cookie);
    expect(r.body.started).toBe(true);
    const after = await chief.state(key.address);
    expect(after).toMatchObject({ status: "idle", currentRun: null, inFlight: [] });
    expect(after.lastRun).toMatchObject({ id: r.body.runId, trigger: "run_now", stage: "done" });
    expect(open(after).map((c) => c.id).sort()).toEqual(cards); // unchanged wallet: the same cards
    // The page saw the stuck run cleared (idle with no current run) before the new run began.
    const cleared = ws.states.findIndex((s) => s.status === "idle" && s.currentRun === null);
    const began = ws.states.findIndex((s) => s.status === "running" && s.currentRun?.id === r.body.runId);
    expect(cleared).toBeGreaterThanOrEqual(0);
    expect(began).toBeGreaterThan(cleared);
    ws.close();
  });

  it("the regular check (every 4 hours) clears it too", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    await chief.signInAndFirstRun(key);
    await chief.patchState(key.address, (s) => stuck(s, 10 * 60_000));
    const after = await chief.tick(key.address);
    expect(after.status).toBe("idle");
    expect(after.lastRun).toMatchObject({ trigger: "schedule", stage: "done" });
    expect(after.lastRun!.id).not.toMatch(/^stuck-/);
  });
});

describe.concurrent("Run now's gaps", () => {
  let chief: Chief;
  const world = new World();
  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(() => chief?.close());

  it("the owner may run again after 30 seconds, not before", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const soon = await chief.post<{ started: boolean; reason: string }>("/api/agent/run-now", {}, cookie);
    expect(soon.body.started).toBe(false);
    expect(soon.body.reason).toMatch(/^ran \d+ s ago; try again shortly$/);
    await chief.ageLastRun(key.address, 25);
    expect((await chief.post<{ started: boolean }>("/api/agent/run-now", {}, cookie)).body.started).toBe(false);
    await chief.ageLastRun(key.address, 31);
    expect((await chief.post<{ started: boolean }>("/api/agent/run-now", {}, cookie)).body.started).toBe(true);
  });

  it("anyone else (a peek, or the owner's wallet without the owner's session) waits 2 minutes", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const name = `peek-${key.address}`;
    expect((await chief.post<{ started: boolean }>("/api/peek", { address: key.address })).body.started).toBe(true);
    const again = await chief.post<{ started: boolean; reason: string }>("/api/agent/run-now", { wallet: key.address });
    expect(again.body).toMatchObject({ started: false, agentName: name });
    await chief.ageLastRun(name, 31);
    expect((await chief.post<{ started: boolean }>("/api/peek", { address: key.address })).body.started).toBe(false);
    await chief.ageLastRun(name, 115);
    expect((await chief.post<{ started: boolean }>("/api/peek", { address: key.address })).body.started).toBe(false);
    await chief.ageLastRun(name, 121);
    expect((await chief.post<{ started: boolean }>("/api/peek", { address: key.address })).body.started).toBe(true);
    // Refused requests cost nothing: no outside call was made for them.
    const m = world.mark();
    await chief.post("/api/peek", { address: key.address });
    expect(world.since(m)).toEqual([]);
  });

  it("refuses what is not a wallet address", async ({ expect }) => {
    for (const bad of ["", "not-an-address", "0".repeat(44), "<script>"]) {
      expect((await chief.post("/api/peek", { address: bad })).status).toBe(400);
      expect((await chief.post("/api/agent/run-now", { wallet: bad })).status).toBe(400);
    }
  });
});

