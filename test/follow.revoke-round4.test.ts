// Round 4 of "revoked is a checked fact", on the desk with the stand-in chain:
//   1. one misleading read never strands a healthy account: without a revoke from this app, two empty reads a pass
//      apart; reads alone that called it revoked are undone (healthy again, a journal line) when a read finds it live;
//   2. a revoke that can't be confirmed falls back to hourly passes after 30 minutes, saying why, but never while its
//      own end or a change sent before it is unknown;
//   3. a permission that can't be read counts (never confirmed revoked on it) and is never put in a removal;
//   plus a read that says `complete: false` with nothing live, and a desk stored by the deployed code (revokedAt set)
//   with a permission actually live.
import { describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type FollowAccount, type FollowChain, type LivePermissions } from "../src/core/follow/contract";
import { Desk, DESK_PASS_MS, REVOKE_CHECKING_WORDS, REVOKE_CONFIRM_MS, REVOKE_LEFT_WORDS, REVOKE_STUCK_WORDS, REVOKED_PASS_MS, REVOKED_WORDS, type DeskStore } from "../src/core/follow/desk";
import { fakeAddress, fakeEffect } from "../src/core/follow/fakeChain";
import { permissionGone } from "../src/core/squads/chain";
import { FakeDeskWorld, pushEvent, setUpOneByOne } from "./e2e/support/follow";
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
type Read = Awaited<ReturnType<FollowChain["read"]>>;
type Rig = { w: FakeDeskWorld; desk: Desk; owner: TestKey; store: MapStore; lie: ((x: Read) => Read)[] };
/** A Breakout account; `lie` holds answers to give in place of the next reads (one each), for a misleading node. */
async function breakout(): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const lie: ((x: Read) => Read)[] = [];
  const c = w.chain();
  const chain: FollowChain = {
    setup: c.setup.bind(c),
    setupStep: c.setupStep.bind(c),
    setupProgress: c.setupProgress.bind(c),
    policySwap: c.policySwap.bind(c),
    policyProbe: c.policyProbe.bind(c),
    ownerAction: c.ownerAction.bind(c),
    read: async (a: FollowAccount) => {
      const x = await c.read(a);
      const f = lie.shift();
      return f ? f(x) : x;
    },
  };
  const desk = new Desk(store, w, chain, owner.address, { following: () => true });
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  const { last } = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
  expect(last.status, JSON.stringify(last.body)).toBe(200);
  await desk.tick();
  return { w, desk, owner, store, lie };
}
/** A read that says both permissions are gone and nothing else is live (a lagging or faulty node). */
const allGone = (x: Read): Read => ({ ...x, ok: false, problems: [permissionGone("buy permission"), permissionGone("sell permission")], permissions: { live: [], complete: true } });
const withPermissions = (p: LivePermissions) => (x: Read): Read => ({ ...x, permissions: p });
type Built = { status: number; body: Record<string, unknown> };
const build = (r: Rig, o: Record<string, unknown>): Promise<Built> => r.desk.prepareOwnerAction(o as never);
const submit = async (r: Rig, b: Built) => r.desk.submitOwnerAction(b.body.actionId, await signWire(b.body.transaction as string, r.owner));
async function revoke(r: Rig) {
  const b = await build(r, { kind: "revoke" });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  return submit(r, b);
}
const pass = async (r: Rig, ms = DESK_PASS_MS) => {
  r.w.clock += ms;
  return r.desk.tick();
};
/** Late enough that an idle desk reads the chain (every 30 minutes with nothing to watch). */
const readPass = (r: Rig) => pass(r, 31 * 60_000);
const boughtOk = async (r: Rig, seq: number) => {
  await r.desk.onEvents([pushEvent("opened", seq, { at: new Date(r.w.clock).toISOString() })]);
  await r.desk.tick();
  return r.desk.state().journal.find((e) => e.ticketId.includes(`tk:${seq}:opened`) && e.side === "buy");
};
const LEFT = new RegExp(`^${REVOKE_LEFT_WORDS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

describe("1. one misleading read never strands a healthy account", () => {
  it("one empty read (no revoke from here): not revoked; the next pass reads it live; the account buys as before", async () => {
    const r = await breakout();
    r.lie.push(allGone);
    const next = await readPass(r);
    let s = r.desk.state();
    expect(s.revoked).toBe(false);
    expect(next.next! - r.w.clock).toBe(DESK_PASS_MS); // the second read comes a minute later
    await pass(r); // a true read
    s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: false, status: "watching" });
    expect(await boughtOk(r, 970)).toMatchObject({ state: "landed" });
    expect(String((await build(r, { kind: "deposit", amountRaw: "1000000" })).body.error ?? "")).not.toMatch(/revoked/);
  });

  it("two empty reads a pass apart: revoked by reads; a later read finds it live: healthy again, said in the journal, buys again", async () => {
    const r = await breakout();
    r.lie.push(allGone, allGone, allGone);
    await readPass(r);
    const second = await pass(r);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
    expect(second.next! - r.w.clock).toBe(REVOKED_PASS_MS); // revoked: hourly (sells and backstops wait for it)
    await pass(r, REVOKED_PASS_MS); // still misleading
    expect(r.desk.state().revoked).toBe(true);
    await pass(r, REVOKED_PASS_MS); // a true read: both permissions in place
    const s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: false, status: "watching", problem: null });
    expect(s.journal.some((e) => e.why === "Chief had read this account as revoked, but a later read found its permissions in place, so it is running again as before. No revoke from here took effect.")).toBe(true);
    expect(await boughtOk(r, 971)).toMatchObject({ state: "landed" });
    expect((await build(r, { kind: "limits", usdcDailyCapUsd: 60, perSwapMaxUsd: 20 })).status).toBe(200);
    expect(String((await build(r, { kind: "deposit", amountRaw: "1000000" })).body.error ?? "")).not.toMatch(/revoked/);
    // ...and it stays healthy: the next passes come at the normal pace, not every minute for good.
    const later = await pass(r);
    expect(later.next! - r.w.clock).toBe(DESK_PASS_MS); // a Breakout desk's normal minute pass (its site read)
    expect(r.desk.state().revoking).toBe(false);
  });

  it("with a revoke from here, one empty read is enough", async () => {
    const r = await breakout();
    expect((await revoke(r)).status).toBe(200);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });

  it("a read whose two requests disagree is complete: false: proves nothing, the account as it was", async () => {
    const r = await breakout();
    r.lie.push(withPermissions({ live: [], complete: false }), withPermissions({ live: [], complete: false }));
    await readPass(r);
    await pass(r);
    expect(r.desk.state()).toMatchObject({ revoked: false, revoking: false });
  });

  it("complete: false with nothing live after a revoke from here: never revoked on it; checking; revoked on the first complete read", async () => {
    const r = await breakout();
    r.lie.push(withPermissions({ live: [], complete: false }));
    expect((await revoke(r)).status).toBe(200);
    expect(r.desk.state()).toMatchObject({ revoked: false, revoking: true, problem: REVOKE_CHECKING_WORDS });
    await pass(r);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });

  it("a desk stored by the deployed code with revokedAt set and a permission actually live: still in place, Remove the key offered", async () => {
    const r = await breakout();
    const d = JSON.parse(r.store.get("desk")!);
    // As main stored it: revokedAt only (no revokeAsked, no revokedByRead, no live count).
    r.store.put("desk", JSON.stringify({ ...d, revokedAt: new Date(r.w.clock - 3_600_000).toISOString() }));
    expect(r.desk.state()).toMatchObject({ revoked: true });
    await pass(r, REVOKED_PASS_MS); // the revoked pass reads the chain: both permissions live
    const s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: true, status: "problem" });
    expect(s.problem).toMatch(LEFT);
    expect(await boughtOk(r, 972)).toMatchObject({ state: "skipped" });
    // Remove the key: removes both, and the read confirms it.
    expect((await revoke(r)).status).toBe(200);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });
});

describe("1b. a revoke sent from here whose end isn't known", () => {
  it("counts as this app's revoke: two empty reads confirm it; a step 2 landing after makes it 'still in place', never 'running again'", async () => {
    const r = await breakout();
    r.w.twoStepChanges = true;
    const change = { kind: "limits", usdcDailyCapUsd: 100, perSwapMaxUsd: 40 };
    expect((await submit(r, await build(r, change))).body).toMatchObject({ more: true }); // step 1 landed
    const step2 = await build(r, change);
    r.w.sendPlan = ["lost"];
    expect((await submit(r, step2)).status).toBe(202); // step 2: end unknown
    const create = r.w.sent.at(-1)!;
    const rv = await build(r, { kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await submit(r, rv)).status).toBe(202); // the revoke: end unknown
    r.w.apply(r.w.sent.at(-1)!.effect); // it landed; Solana hasn't said so
    await pass(r);
    expect(r.desk.state().revoked).toBe(false); // one empty read: not yet, its end is unknown
    await pass(r);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
    // The step 2 sent before the revoke lands now.
    r.w.landed.set(create.signature, true);
    r.w.apply(create.effect);
    await pass(r);
    const s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: true, status: "problem" });
    expect(s.problem).toMatch(LEFT);
    expect(s.journal.some((e) => /running again as before/.test(e.why ?? ""))).toBe(false);
    expect(await boughtOk(r, 980)).toMatchObject({ state: "skipped" });
  });

  it("reported failed by Solana: no revoke was sent; the account stays healthy and buys", async () => {
    const r = await breakout();
    const rv = await build(r, { kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await submit(r, rv)).status).toBe(202);
    expect(r.desk.state().revoking).toBe(true);
    r.w.landed.set(r.w.sent.at(-1)!.signature, false); // Solana: it failed, nothing changed
    await pass(r);
    expect(r.desk.state()).toMatchObject({ revoked: false, revoking: false, status: "watching" });
    expect(await boughtOk(r, 981)).toMatchObject({ state: "landed" });
  });

  it("reported failed after misleading reads had confirmed it: reads alone, so a later live read makes it healthy again", async () => {
    const r = await breakout();
    const rv = await build(r, { kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await submit(r, rv)).status).toBe(202);
    r.lie.push(allGone, allGone);
    await pass(r);
    await pass(r);
    expect(r.desk.state().revoked).toBe(true);
    r.w.landed.set(r.w.sent.at(-1)!.signature, false); // then Solana: it failed
    await pass(r, REVOKED_PASS_MS); // settle (failed) and a true read: permissions in place
    const s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: false, status: "watching" });
    expect(s.journal.some((e) => e.why === "Chief had read this account as revoked, but a later read found its permissions in place, so it is running again as before. No revoke from here took effect.")).toBe(true);
    expect(await boughtOk(r, 982)).toMatchObject({ state: "landed" });
  });
});

describe("2. a revoke that can't be confirmed", () => {
  it("looks every minute for 30 minutes, then hourly, saying why and what to do; Remove the key stays offered", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    const theirs = await fakeAddress("rent-elsewhere");
    r.w.permissions.set(a.vault, [{ address: theirs, namesKey: true, ownerRent: false }]);
    expect((await revoke(r)).status).toBe(200);
    let next = await pass(r);
    expect(next.next! - r.w.clock).toBe(DESK_PASS_MS);
    expect(r.desk.state().problem).toMatch(LEFT);
    for (let t = 0; t < 30; t++) next = await pass(r);
    expect(next.next! - r.w.clock).toBe(REVOKED_PASS_MS);
    const s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: true, status: "problem" });
    expect(s.problem!.startsWith(REVOKE_STUCK_WORDS)).toBe(true);
    expect(s.problem).toContain("can't remove");
    expect(s.problem).toContain(theirs);
    // Pressing again is still offered (here: nothing it can remove is left, said plainly).
    expect((await build(r, { kind: "revoke" })).body.error).toMatch(/can't remove/);
  });

  it("never falls back while a revoke's own end is unknown", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    r.w.permissions.set(a.vault, [{ address: await fakeAddress("rent-elsewhere-2"), namesKey: true, ownerRent: false }]);
    expect((await revoke(r)).status).toBe(200); // lands; one permission it can't remove stays
    await pass(r, 29 * 60_000);
    // A second press now (say, the stuck one became the owner's to remove): its end unknown.
    r.w.permissions.set(a.vault, [{ address: await fakeAddress("rent-elsewhere-2"), namesKey: true, ownerRent: true }]);
    const again = await build(r, { kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await submit(r, again)).status).toBe(202);
    const next = await pass(r, 2 * 60_000); // 31 minutes after the first revoke, the second's end still unknown
    expect(next.next! - r.w.clock).toBe(DESK_PASS_MS);
  });
});

describe("3. a permission that can't be read", () => {
  it("counts (never confirmed revoked on it), is reported, and is never put in a removal", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    const odd = await fakeAddress("unreadable-policy");
    r.w.permissions.set(a.vault, [{ address: odd, namesKey: false, ownerRent: true, readable: false }]);
    const b = await build(r, { kind: "revoke" });
    expect((fakeEffect(b.body.transaction as string)?.removes ?? "").split(",")).toEqual([a.buyPolicy, a.sellPolicy]);
    expect((await submit(r, b)).status).toBe(200);
    const s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: true });
    expect(s.problem).toMatch(LEFT);
    expect(s.problem).toContain(`a permission on this account can't be read (number 3, ${odd})`);
  });
});

describe("4. constants", () => {
  it("30 minutes of minute passes before hourly", () => {
    expect(REVOKE_CONFIRM_MS).toBe(30 * 60_000);
  });
});
