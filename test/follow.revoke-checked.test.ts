// "Revoked" is a fact a read of the chain checked, never an event the desk assumes: on the desk, with the stand-in chain
// representing each state a revoke can leave (the recorded buy permission live and the sell one gone; another
// permission naming the trading key live; one whose rent goes elsewhere; the owner's own policy that doesn't name the
// key), the race the second review found (a revoke BUILT before step 2 landed, then sent), its two-tab form, a revoke
// in parts, a read that fails, a revoke made outside the app, and deposits while a revoke is under way.
import { describe, expect, it } from "vitest";
import { getBase58Decoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowAccount, type FollowChain } from "../src/core/follow/contract";
import { Desk, DESK_PASS_MS, REVOKE_CHECKING_WORDS, REVOKE_LEFT_WORDS, REVOKED_PASS_MS, REVOKED_WORDS, type DeskStore } from "../src/core/follow/desk";
import { fakeAddress, fakeEffect } from "../src/core/follow/fakeChain";
import { planKeyRing } from "../src/core/follow/planKey";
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
type Rig = { w: FakeDeskWorld; desk: Desk; owner: TestKey; plan: boolean };
async function breakout(chainOf: (w: FakeDeskWorld) => FollowChain = (w) => w.chain()): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const desk = new Desk(new MapStore(), w, chainOf(w), owner.address, { following: () => true });
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  const { last } = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
  expect(last.status, JSON.stringify(last.body)).toBe(200);
  await desk.tick();
  return { w, desk, owner, plan: false };
}
const EXTRA = Array.from({ length: 6 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(100 + i)));
async function plan(buyMints: string[]): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  w.prices_[OTHER_MINT] = 2;
  const store = new MapStore();
  const owner = await newKey();
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const { last } = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints } as never);
  expect(last.status, JSON.stringify(last.body)).toBe(200);
  await desk.tick();
  return { w, desk, owner, plan: true };
}
type Built = { status: number; body: Record<string, unknown> };
const build = (r: Rig, o: Record<string, unknown>): Promise<Built> => r.desk.prepareOwnerAction(o as never);
const submit = async (r: Rig, b: Built) => r.desk.submitOwnerAction(b.body.actionId, await signWire(b.body.transaction as string, r.owner));
const view = (r: Rig) => (r.plan ? r.desk.planState(true) : r.desk.state());
async function revoke(r: Rig) {
  const b = await build(r, { kind: "revoke" });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  expect((await submit(r, b)).status).toBe(200);
}
const pass = async (r: Rig) => {
  r.w.clock += DESK_PASS_MS;
  return r.desk.tick();
};
/** A pass late enough that an idle desk reads the chain (every 30 minutes with nothing to watch). */
const readPass = async (r: Rig) => {
  r.w.clock += 31 * 60_000;
  return r.desk.tick();
};
/** The addresses a built revoke removes (its fake memo). */
const removedBy = async (_r: Rig, b: Built) => (fakeEffect(b.body.transaction as string)?.removes ?? "").split(",").filter(Boolean);
const LEFT = new RegExp(`^${REVOKE_LEFT_WORDS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

describe("race A: a revoke built before step 2 landed, then sent", () => {
  const cases: [string, () => Promise<Rig>, Record<string, unknown>][] = [
    [
      "Breakout, limits",
      async () => {
        const r = await breakout();
        r.w.twoStepChanges = true;
        return r;
      },
      { kind: "limits", usdcDailyCapUsd: 100, perSwapMaxUsd: 40 },
    ],
    ["a plan, tokens", () => plan([BREAKOUT_MINT]), { kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT, ...EXTRA.slice(0, 3)] }],
  ];
  for (const [name, make, change] of cases) {
    it(`${name}: step 2's end unknown, the revoke built, a pass records step 2, the stale revoke lands: never "revoked"`, async () => {
      const r = await make();
      expect((await submit(r, await build(r, change))).body).toMatchObject({ ok: true, more: true }); // step 1 landed
      const step2 = await build(r, change);
      r.w.sendPlan = ["lost"];
      expect((await submit(r, step2)).status).toBe(202); // step 2 sent, end unknown
      const before = view(r).account!;
      // The owner opens Remove the key: built now, when the only live permission is the sell one.
      const rv = await build(r, { kind: "revoke" });
      expect(await removedBy(r, rv)).toEqual([before.sellPolicy]);
      // While the wallet popup is open, a pass finds step 2 landed and records it (no revoke has been sent yet).
      const create = r.w.sent.at(-1)!;
      r.w.landed.set(create.signature, true);
      r.w.apply(create.effect);
      await pass(r);
      const recorded = view(r).account!;
      expect(recorded.buyPolicy).not.toBe(before.buyPolicy);
      // The stale revoke is signed: it removes only the sell permission.
      expect((await submit(r, rv)).status).toBe(200);
      const s = view(r);
      expect(s).toMatchObject({ revoked: false, revoking: true, revokedAt: null, status: "problem" });
      expect(s.problem).toMatch(LEFT);
      expect(s.problem).not.toBe(REVOKED_WORDS);
      // Nothing is bought, and the desk keeps looking every minute.
      if (!r.plan) {
        await r.desk.onEvents([pushEvent("opened", 950)]);
        const next = await pass(r);
        expect(next.next! - r.w.clock).toBe(DESK_PASS_MS);
        expect(r.desk.state().journal.find((e) => e.ticketId.includes("tk:950:opened"))).toMatchObject({ state: "skipped" });
      }
      // Remove the key again: the live buy permission goes, and a read confirms the account revoked.
      const again = await build(r, { kind: "revoke" });
      expect(await removedBy(r, again)).toEqual([recorded.buyPolicy]);
      expect((await submit(r, again)).status).toBe(200);
      expect(view(r)).toMatchObject({ revoked: true, revoking: false, problem: REVOKED_WORDS });
    });

    it(`${name}, two tabs: one finishes step 2 while the other's revoke was built before; the revoke lands after`, async () => {
      const r = await make();
      expect((await submit(r, await build(r, change))).body).toMatchObject({ more: true });
      const rv = await build(r, { kind: "revoke" }); // tab 2: built while half done
      expect((await submit(r, await build(r, change))).body).toMatchObject({ ok: true }); // tab 1: step 2 lands
      expect((await submit(r, rv)).status).toBe(200); // tab 2: the stale revoke
      expect(view(r)).toMatchObject({ revoked: false, revoking: true, status: "problem" });
      expect(view(r).problem).toMatch(LEFT);
      await revoke(r);
      expect(view(r)).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
    });
  }
});

describe("each state a revoke can leave, as read from the chain", () => {
  it("the recorded buy permission live, the sell one removed outside the app: not revoked (a buy permission is live)", async () => {
    const r = await breakout();
    r.w.flags.add(await fakeAddress(`${r.desk.state().account!.sellPolicy}:removed`));
    await readPass(r);
    expect(r.desk.state()).toMatchObject({ revoked: false, revoking: false, status: "problem", problem: "sell permission: not in place" });
  });
  it("both removed outside the app: revoked, confirmed by a second read a pass later (no revoke sent here)", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    r.w.flags.add(await fakeAddress(`${a.buyPolicy}:removed`));
    r.w.flags.add(await fakeAddress(`${a.sellPolicy}:removed`));
    await readPass(r);
    expect(r.desk.state().revoked).toBe(false); // one empty read is not enough without a revoke from here
    await pass(r);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });
  it("another permission naming the trading key: Revoke removes it too, then revoked", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    const extra = await fakeAddress("extra-key-permission");
    r.w.permissions.set(a.vault, [{ address: extra, namesKey: true, ownerRent: true }]);
    await readPass(r);
    expect(r.desk.state().problem).toMatch(/another permission is in place on this account/);
    const b = await build(r, { kind: "revoke" });
    expect(await removedBy(r, b)).toEqual([a.buyPolicy, extra, a.sellPolicy]);
    expect((await submit(r, b)).status).toBe(200);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });
  it("one naming the key whose rent goes elsewhere: left out (it can't block the rest), reported, never revoked", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    const theirs = await fakeAddress("not-the-owners-rent");
    r.w.permissions.set(a.vault, [{ address: theirs, namesKey: true, ownerRent: false }]);
    const b = await build(r, { kind: "revoke" });
    expect(await removedBy(r, b)).toEqual([a.buyPolicy, a.sellPolicy]);
    expect((await submit(r, b)).status).toBe(200);
    const s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: true });
    expect(s.problem).toMatch(LEFT);
    expect(s.problem).toContain("can't remove");
    // Pressing again: nothing the owner can remove is left, said plainly (not a server error).
    const again = await build(r, { kind: "revoke" });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/can't remove/);
  });
  it("the owner's own policy that doesn't name the key: left alone, not reported, and the account is revoked", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    const own = await fakeAddress("owners-own-policy");
    r.w.permissions.set(a.vault, [{ address: own, namesKey: false, ownerRent: true }]);
    await readPass(r);
    expect(r.desk.state().status).toBe("watching");
    const b = await build(r, { kind: "revoke" });
    expect(await removedBy(r, b)).toEqual([a.buyPolicy, a.sellPolicy]);
    expect((await submit(r, b)).status).toBe(200);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });
});

describe("a revoke in parts, a read that fails, deposits meanwhile", () => {
  it("in parts: still in place after each part (no buys, no deposits), the sell permission last, revoked after the last", async () => {
    const r = await breakout();
    const a = r.desk.state().account!;
    r.w.permissions.set(a.vault, [{ address: await fakeAddress("extra-1"), namesKey: true, ownerRent: true }, { address: await fakeAddress("extra-2"), namesKey: true, ownerRent: true }]);
    r.w.revokeMax = 2;
    const first = await build(r, { kind: "revoke" });
    expect(first.body.more).toBe(true);
    expect(await removedBy(r, first)).not.toContain(a.sellPolicy);
    expect((await submit(r, first)).status).toBe(200);
    let s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: true, status: "problem" });
    expect(s.problem).toMatch(LEFT);
    const dep = await build(r, { kind: "deposit", amountRaw: "1000000" });
    expect(dep.status).toBe(409);
    expect(dep.body.error).toMatch(/revoked/);
    const last = await build(r, { kind: "revoke" });
    expect(last.body.more).toBeUndefined();
    expect((await removedBy(r, last)).at(-1)).toBe(a.sellPolicy);
    expect((await submit(r, last)).status).toBe(200);
    s = r.desk.state();
    expect(s).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });

  it("a read that fails after the revoke landed: never revoked on it; checking, every minute; revoked once a read works", async () => {
    let broken = false;
    const r = await breakout((w) => {
      const c = w.chain();
      return { setup: c.setup.bind(c), setupStep: c.setupStep.bind(c), setupProgress: c.setupProgress.bind(c), policySwap: c.policySwap.bind(c), policyProbe: c.policyProbe.bind(c), ownerAction: c.ownerAction.bind(c), read: (a: FollowAccount) => (broken ? Promise.reject(new Error("rpc down")) : c.read(a)) };
    });
    broken = true;
    await revoke(r);
    let s = r.desk.state();
    expect(s).toMatchObject({ revoked: false, revoking: true, revokedAt: null, problem: REVOKE_CHECKING_WORDS });
    const next = await pass(r);
    expect(next.next! - r.w.clock).toBe(DESK_PASS_MS);
    expect(r.desk.state().revoked).toBe(false);
    broken = false;
    const after = await pass(r);
    s = r.desk.state();
    expect(s).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
    expect(after.next! - r.w.clock).toBe(REVOKED_PASS_MS);
  });

  it("a revoke whose end isn't known: deposits refused, buys refused, checking", async () => {
    const r = await breakout();
    const rv = await build(r, { kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await submit(r, rv)).status).toBe(202);
    expect(r.desk.state()).toMatchObject({ revoked: false, revoking: true, problem: REVOKE_CHECKING_WORDS });
    expect((await build(r, { kind: "deposit", amountRaw: "1000000" })).status).toBe(409);
    await r.desk.onEvents([pushEvent("opened", 960)]);
    await pass(r);
    expect(r.desk.state().journal.find((e) => e.ticketId.includes("tk:960:opened"))).toMatchObject({ state: "skipped", why: "you are removing the key: no buys; sells go on until it is done" });
  });
});
