// More checks of the Dec 5 additions, desk side: the desks' Solana allowance enforced on everything but what
// protects money; a revoked desk still settling a sale already sent; revokes read from the chain (made elsewhere, or a
// sent one never found); each network's share of plan token checks; the halted words tied to the chain's own.
import { describe, expect, it } from "vitest";
import { getBase58Decoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowRule } from "../src/core/follow/contract";
import { Desk, DESK_PASS_MS, FLAG_HALTED, HELIUS_OUT_WORDS, IDLE_PASS_MS, PLAN_CHECKS_HELIUS_OUT, PLAN_CHECKS_NETWORK_FULL, REVOKED_PASS_MS, type DeskStore } from "../src/core/follow/desk";
import { fakeAddress } from "../src/core/follow/fakeChain";
import { planKeyRing } from "../src/core/follow/planKey";
import { FLAG_MISSING } from "../src/core/squads/chain";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, OTHER_MINT, pushEvent, setUpOneByOne, testWrapSecret } from "./e2e/support/follow";
import { newKey, signWire, type TestKey } from "./e2e/support/keys";

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}
type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey };
async function breakout(w?: FakeDeskWorld): Promise<Rig> {
  w ??= await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const desk = new Desk(store, w, w.chain(), owner.address);
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  expect((await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w!.simulateNow(t))).last.status).toBe(200);
  await desk.tick();
  return { w, desk, store, owner };
}
async function plan(w?: FakeDeskWorld): Promise<Rig> {
  w ??= await FakeDeskWorld.create();
  w.prices_[OTHER_MINT] = 2;
  const owner = await newKey();
  const store = new MapStore();
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  expect((await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w!.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [BREAKOUT_MINT] })).last.status).toBe(200);
  await desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false });
  await desk.tick();
  return { w, desk, store, owner };
}
async function ownerAction(r: Rig, body: Parameters<Desk["prepareOwnerAction"]>[0]) {
  const a = await r.desk.prepareOwnerAction(body);
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  const done = await r.desk.submitOwnerAction(a.body.actionId, await signWire(a.body.transaction as string, r.owner));
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done;
}
async function addRule(r: Rig, shape: unknown) {
  const p = await r.desk.previewRule({ rule: shape });
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  return ((await r.desk.saveRule(p.body.previewId)).body.rule as FollowRule).id;
}
const swaps = (w: FakeDeskWorld) => w.sent.map((x) => x.effect).filter((e) => e?.kind === "swap");
const at = (r: Rig) => ({ at: new Date(r.w.clock).toISOString() });

describe("1: the desks' Solana allowance", () => {
  it("used up: no new buys and no scheduled reads, said plainly; a sale, its reads and the owner's controls go on", async () => {
    const r = await breakout();
    // The "used up" note is written once per UTC day and this test moves the clock 90 minutes, so start clear of
    // midnight UTC: without this the test fails when it is run in the hour and a half before it.
    const DAY_MS = 86_400_000;
    if (DAY_MS - (r.w.clock % DAY_MS) < 4 * IDLE_PASS_MS) r.w.clock += 4 * IDLE_PASS_MS;
    await r.desk.onEvents([pushEvent("opened", 950, at(r))]);
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1);
    r.w.heliusLeft = false;
    const reads = r.w.chainReads;
    for (let i = 0; i < 3; i++) {
      r.w.clock += IDLE_PASS_MS; // well past every read's cadence
      await r.desk.tick();
    }
    expect(r.w.chainReads).toBe(reads); // no scheduled read
    let s = r.desk.state();
    expect(s.problem).toBe(HELIUS_OUT_WORDS);
    expect(s.journal.filter((e) => e.ticketId.startsWith("note:helius:"))).toHaveLength(1);
    // A new trade: not bought. Breakout's exit of the one held: sold (and its account read for it).
    await r.desk.onEvents([pushEvent("opened", 951, at(r)), pushEvent("closed", 950, at(r))]);
    await r.desk.tick();
    s = r.desk.state();
    expect(s.journal.find((e) => e.ticketId.startsWith("tk:951:opened"))).toMatchObject({ state: "skipped", why: "the desks' daily Solana allowance is used up: no new buys until 00:00 UTC; sales and stop-losses go on" });
    expect(swaps(r.w).map((e) => e!.side)).toEqual(["buy", "sell"]);
    expect(s.positions.find((p) => p.tradeSeq === 950)!.status).toBe("closed");
    // The owner's controls never wait on it.
    await ownerAction(r, { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" });
    await ownerAction(r, { kind: "stop" });
    // Room again: the note goes.
    r.w.heliusLeft = true;
    r.w.clock += 60_000;
    await r.desk.tick();
    expect(r.desk.state().problem).not.toBe(HELIUS_OUT_WORDS);
  });

  it("a plan: rule buys and token checks wait; a rule that sells still sells", async () => {
    const r = await plan();
    await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 10 }, once: true });
    await r.desk.tick();
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1);
    r.w.heliusLeft = false;
    await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 5 }, once: true });
    await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 60_000).toISOString() }, action: { kind: "sell", sharePct: 100 }, once: true });
    r.w.clock += 60_000;
    await r.desk.tick();
    await r.desk.tick();
    expect(swaps(r.w).map((e) => e!.side)).toEqual(["buy", "sell"]);
    expect(r.desk.state().journal.some((e) => e.side === "buy" && e.state === "skipped" && /Solana allowance/.test(e.why ?? ""))).toBe(true);
    expect((await r.desk.previewTokens([OTHER_MINT])).body).toEqual({ error: PLAN_CHECKS_HELIUS_OUT });
  });
});

describe("2: a revoked desk still settles a sale already sent", () => {
  it("the journal and the held amount settle after the revoke", async () => {
    const r = await breakout();
    await r.desk.onEvents([pushEvent("opened", 960, at(r))]);
    await r.desk.tick();
    r.w.sendPlan = ["lost"]; // the sale goes out, its answer is lost
    await r.desk.onEvents([pushEvent("closed", 960, at(r))]);
    await r.desk.tick();
    expect(r.desk.state().journal.find((e) => e.ticketId.startsWith("tk:960:closed") && e.side === "sell")!.state).toBe("unknown");
    const sale = r.w.sent.at(-1)!;
    await ownerAction(r, { kind: "revoke" });
    expect(r.desk.state().revokedAt).toBeTruthy();
    // It had landed after all.
    r.w.landed.set(sale.signature, true);
    r.w.apply(sale.effect);
    r.w.clock += 60_000;
    await r.desk.tick();
    const s = r.desk.state();
    expect(s.journal.find((e) => e.ticketId.startsWith("tk:960:closed") && e.side === "sell")!.state).toBe("landed");
    expect(s.positions.find((p) => p.tradeSeq === 960)).toMatchObject({ status: "closed", heldRaw: "0" });
  });
});

describe("4: a revoke read from the chain", () => {
  it("made outside Chief: both permissions gone on the next read; trading passes stop, balance reads go on", async () => {
    const r = await breakout();
    r.w.flags.add(await fakeAddress(`${r.desk.state().account!.settings}:revoked`)); // revoked from another app
    r.w.clock += IDLE_PASS_MS;
    // No revoke from here: a second empty read on the next pass (a minute later) confirms it (round 4).
    expect((await r.desk.tick()).next).toBe(r.w.clock + DESK_PASS_MS);
    expect(r.desk.state().revokedAt).toBeNull();
    r.w.clock += DESK_PASS_MS;
    expect((await r.desk.tick()).next).toBe(r.w.clock + REVOKED_PASS_MS);
    expect(r.desk.state()).toMatchObject({ status: "problem", revokedAt: expect.any(String) });
    expect((await r.desk.prepareOwnerAction({ kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" })).status).toBe(200);
  });

  it("a revoke sent here and never found within 30 minutes: the chain says so", async () => {
    const r = await breakout();
    const a = await r.desk.prepareOwnerAction({ kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await r.desk.submitOwnerAction(a.body.actionId, await signWire(a.body.transaction as string, r.owner))).status).toBe(202);
    r.w.clock += 31 * 60_000; // no status found in time: the pending revoke is dropped
    await r.desk.tick();
    expect(r.desk.state().revokedAt).toBeNull();
    // It had landed (Solana's status just never came): the next read finds both permissions gone.
    const sent = r.w.sent.at(-1)!;
    r.w.apply(sent.effect);
    r.w.clock += IDLE_PASS_MS;
    await r.desk.tick();
    r.w.clock += DESK_PASS_MS; // its end never found: a second empty read confirms it (round 4)
    await r.desk.tick();
    expect(r.desk.state().revokedAt).toBeTruthy();
  });

  it("half way through a token change (only the buy permission gone) is not a revoke", async () => {
    const r = await plan();
    const list = [BREAKOUT_MINT, OTHER_MINT, ...Array.from({ length: 3 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(70 + i)))];
    const first = await ownerAction(r, { kind: "tokens", buyMints: list });
    expect(first.body.more).toBe(true);
    r.w.clock += IDLE_PASS_MS;
    await r.desk.tick();
    expect(r.desk.planState(true).revokedAt).toBeNull();
  });
});

describe("3: each network's share of plan token checks", () => {
  it("wallets on one network share it; another network has its own", async () => {
    const w = await FakeDeskWorld.create();
    w.networkShare = 10;
    const a = await plan(w);
    const b = await plan(w);
    const seven = Array.from({ length: 7 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(80 + i)));
    expect((await a.desk.previewTokens(seven, "203.0.113.1")).status).toBe(200);
    expect((await b.desk.previewTokens(seven, "203.0.113.1")).body).toEqual({ error: PLAN_CHECKS_NETWORK_FULL });
    expect((await b.desk.previewTokens(seven, "198.51.100.2")).status).toBe(200);
    expect((await b.desk.startSetup({ depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: seven.slice(0, 5), network: "203.0.113.1" })).status).toBe(409); // already set up
    expect((await a.desk.prepareOwnerAction({ kind: "tokens", buyMints: seven.slice(0, 4), network: "203.0.113.1" })).body).toEqual({ error: PLAN_CHECKS_NETWORK_FULL });
  });
});

describe("6b: the halted words follow the chain's own", () => {
  it("the desk recognises a missing flag by the chain's FLAG_MISSING (one shared constant)", async () => {
    const r = await breakout();
    r.w.flags.add(await fakeAddress(`${r.desk.state().account!.stopFlag}:closed`));
    r.w.clock += IDLE_PASS_MS;
    await r.desk.tick();
    const data = JSON.parse(r.store.get("desk")!);
    expect(data.chain.problems).toContain(FLAG_MISSING);
    expect(r.desk.state().problem).toBe(FLAG_HALTED);
  });
});
