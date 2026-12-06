// A change of the buy permission ("limits", both features; a plan's "tokens") against Remove the key, and against
// stale builds, on the desk with the stand-in chain:
//   - path (a): a change sent with no known end lands; the owner revokes before the desk learns it; the late settle
//     never records the new account on the revoked desk;
//   - path (b): a step 2 built before a revoke is never sent after it;
//   - a revoke sent with no known end: no buys, no change, nothing recorded;
//   - revoke during a half-done change; a stale step 2 after a later change (two tabs); the built-against check;
//   - finishing a half-done change after the allowlist or the warning changed; a change that failed, or expired;
//   - a permission left live after a revoke: a problem, never "revoked", so Remove the key stays offered;
//   - the chain's refusal reaching the owner as a plain 409 with its words; the limits notes never counting as buys.
import { describe, expect, it } from "vitest";
import { getBase58Decoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowAccount, type FollowChain } from "../src/core/follow/contract";
import { Desk, DESK_PASS_MS, REVOKE_LEFT_WORDS, REVOKED_PASS_MS, REVOKED_WORDS, type DeskStore } from "../src/core/follow/desk";
import { planKeyRing } from "../src/core/follow/planKey";
import { otherPermission } from "../src/core/squads/chain";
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
type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey; following: { v: boolean }; chain: FollowChain };
/** The fake chain, with read() and ownerAction() open to a test's own wrapping. */
function wrapped(w: FakeDeskWorld, o: { read?: FollowChain["read"]; ownerAction?: FollowChain["ownerAction"] } = {}): FollowChain {
  const c = w.chain();
  return {
    setup: c.setup.bind(c),
    setupStep: c.setupStep.bind(c),
    setupProgress: c.setupProgress.bind(c),
    policySwap: c.policySwap.bind(c),
    policyProbe: c.policyProbe.bind(c),
    ownerAction: o.ownerAction ?? c.ownerAction.bind(c),
    read: o.read ?? c.read.bind(c),
  };
}
async function breakout(chainOf: (w: FakeDeskWorld) => FollowChain = (w) => w.chain()): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const store = new MapStore();
  const owner = await newKey();
  const following = { v: true };
  const chain = chainOf(w);
  const desk = new Desk(store, w, chain, owner.address, { following: () => following.v });
  expect((await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE)).status).toBe(200);
  const { last } = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
  expect(last.status, JSON.stringify(last.body)).toBe(200);
  await desk.tick();
  return { w, desk, store, owner, following, chain };
}
const EXTRA = Array.from({ length: 6 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(80 + i)));
async function plan(buyMints: string[] = [BREAKOUT_MINT], chainOf: (w: FakeDeskWorld) => FollowChain = (w) => w.chain()): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  w.prices_[OTHER_MINT] = 2;
  const store = new MapStore();
  const owner = await newKey();
  const chain = chainOf(w);
  const desk = new Desk(store, w, chain, owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const { last } = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints } as never);
  expect(last.status, JSON.stringify(last.body)).toBe(200);
  await desk.tick();
  return { w, desk, store, owner, following: { v: true }, chain };
}
const sign = (r: Rig, t: unknown) => signWire(t as string, r.owner);
type Built = { status: number; body: Record<string, unknown> };
const build = (r: Rig, o: Record<string, unknown>): Promise<Built> => r.desk.prepareOwnerAction(o as never);
const submit = async (r: Rig, b: Built) => r.desk.submitOwnerAction(b.body.actionId, await sign(r, b.body.transaction));
const LIMITS = { kind: "limits", usdcDailyCapUsd: 100, perSwapMaxUsd: 40 };
const TOKENS = { kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT] };
/** The last transaction sent: it lands now (Solana's answer had been lost). */
function landLast(r: Rig) {
  const last = r.w.sent.at(-1)!;
  r.w.landed.set(last.signature, true);
  r.w.apply(last.effect);
  return last;
}
async function revoke(r: Rig) {
  const b = await build(r, { kind: "revoke" });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const s = await submit(r, b);
  expect(s.status, JSON.stringify(s.body)).toBe(200);
}
const sentOf = (r: Rig, action: string) => r.w.sent.filter((x) => x.effect?.kind === "owner" && x.effect.action === action);
const stateOf = (r: Rig) => (r.desk.planState(true) as ReturnType<Desk["planState"]> & { limitsChange?: unknown });

describe("path (a): a change whose end isn't known lands, and the owner revokes before the desk learns it", () => {
  const cases: [string, () => Promise<Rig>, Record<string, unknown>][] = [
    ["Breakout, limits", () => breakout(), LIMITS],
    ["a plan, limits", () => plan(), LIMITS],
    ["a plan, tokens", () => plan(), TOKENS],
  ];
  for (const [name, make, change] of cases)
    it(`${name}: the late settle is noted, never recorded; the desk stays revoked`, async () => {
      const r = await make();
      const before = r.desk.state().account!;
      const b = await build(r, change);
      expect(b.status, JSON.stringify(b.body)).toBe(200);
      r.w.sendPlan = ["lost"];
      expect((await submit(r, b)).status).toBe(202);
      landLast(r); // it did land: the new buy permission is live on chain
      await revoke(r); // before any pass learnt it
      expect(r.desk.state().revokedAt).not.toBe(null);
      // The next passes learn the change landed: noted, not recorded, the account as it was.
      r.w.clock += 61 * 60_000;
      await r.desk.tick();
      const after = stateOf(r);
      expect(after.account).toEqual(before);
      expect(after.status).toBe("problem");
      expect(after.problem).toBe(REVOKED_WORDS);
      expect(after.revokedAt).not.toBe(null);
      expect(after.limitsChange ?? null).toBe(null);
      expect(after.journal.some((e) => /landed after you removed the key: it isn't used/.test(e.why ?? ""))).toBe(true);
      // Nothing more can change the buy permission.
      expect((await build(r, change)).status).toBe(409);
    });
});

describe("path (b): a step 2 built before a revoke is never sent after it", () => {
  it("Breakout, limits in two steps", async () => {
    const r = await breakout();
    r.w.twoStepChanges = true;
    const first = await build(r, LIMITS);
    expect(first.body.more).toBe(true);
    expect((await submit(r, first)).body).toMatchObject({ ok: true, more: true });
    const second = await build(r, LIMITS); // step 2 built
    await revoke(r);
    const sent = sentOf(r, "limits").length;
    const late = await submit(r, second);
    expect(late.status).toBe(409);
    expect(late.body).toEqual({ error: "Not sent: you removed the key, so no new buy permission is put in place. Nothing left your wallet.", notSent: true });
    expect(sentOf(r, "limits")).toHaveLength(sent);
    // After the revoke the half-done change is never offered again.
    expect(r.desk.state().limitsChange).toBe(null);
  });
  it("a plan, tokens in two steps", async () => {
    const r = await plan();
    const list = [BREAKOUT_MINT, OTHER_MINT, ...EXTRA.slice(0, 3)];
    const first = await build(r, { kind: "tokens", buyMints: list });
    expect((await submit(r, first)).body).toMatchObject({ ok: true, more: true });
    const second = await build(r, { kind: "tokens", buyMints: list });
    await revoke(r);
    const sent = sentOf(r, "tokens").length;
    expect((await submit(r, second)).body).toMatchObject({ notSent: true });
    expect(sentOf(r, "tokens")).toHaveLength(sent);
    expect(r.desk.planState(true).tokenChange).toBe(null);
  });
  it("a plan, limits in two steps", async () => {
    const r = await plan([BREAKOUT_MINT, OTHER_MINT, ...EXTRA.slice(0, 3)]);
    const first = await build(r, LIMITS);
    expect((await submit(r, first)).body).toMatchObject({ ok: true, more: true });
    const second = await build(r, LIMITS);
    await revoke(r);
    expect((await submit(r, second)).body).toMatchObject({ notSent: true });
  });
});

describe("a revoke whose end isn't known yet", () => {
  it("no buys, no change built or sent, and a change settling meanwhile is not recorded", async () => {
    const r = await breakout();
    const before = r.desk.state().account!;
    const b = await build(r, LIMITS);
    r.w.sendPlan = ["lost"];
    expect((await submit(r, b)).status).toBe(202); // the limits change: end unknown
    const rv = await build(r, { kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await submit(r, rv)).status).toBe(202); // the revoke: end unknown too
    expect((await build(r, { ...LIMITS, usdcDailyCapUsd: 200 })).body.error).toBe("This account's permissions were revoked: nothing can trade from it again, so its limits can't be changed.");
    // The limits change lands and the desk learns it first: not recorded (a revoke was sent).
    const limitsTx = sentOf(r, "limits").at(-1)!;
    r.w.landed.set(limitsTx.signature, true);
    r.w.apply(limitsTx.effect);
    await r.desk.onEvents([pushEvent("opened", 900)]);
    await r.desk.tick();
    let s = r.desk.state();
    expect(s.account).toEqual(before);
    expect(s.journal.find((e) => e.ticketId.includes("tk:900:opened"))).toMatchObject({ state: "skipped", why: "you are removing the key: no buys; sells go on until it is done" });
    // Then the revoke's end: landed. It was built before the limits change landed, so the new buy permission is still
    // live: not revoked (a read says so), "still in place", nothing bought; a second revoke removes it and a read
    // confirms the account revoked.
    landLast(r);
    r.w.clock += 61_000;
    await r.desk.tick();
    s = r.desk.state();
    expect(s.account).toEqual(before);
    expect(s).toMatchObject({ revoked: false, revoking: true, revokedAt: null, status: "problem" });
    expect(s.problem).toMatch(new RegExp(`^${REVOKE_LEFT_WORDS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    await revoke(r);
    expect(r.desk.state()).toMatchObject({ revoked: true, revoking: false, problem: REVOKED_WORDS });
  });
});

describe("revoke during a half-done change, and stale builds", () => {
  it("revoke while half done: the change can't be finished, nothing is offered, the desk is revoked", async () => {
    const r = await breakout();
    r.w.twoStepChanges = true;
    expect((await submit(r, await build(r, LIMITS))).body).toMatchObject({ more: true });
    expect(r.desk.state().limitsChange).toMatchObject({ usdcDailyCapUsd: 100, perSwapMaxUsd: 40 });
    await revoke(r);
    const s = r.desk.state();
    expect(s.limitsChange).toBe(null);
    expect(s.revokedAt).not.toBe(null);
    expect(s.problem).toBe(REVOKED_WORDS);
    expect((await build(r, LIMITS)).status).toBe(409);
  });

  it("Breakout in two steps at the desk: half done (no buys, not a problem), then finished with the same numbers", async () => {
    const r = await breakout();
    r.w.twoStepChanges = true;
    const before = r.desk.state().account!;
    expect((await submit(r, await build(r, LIMITS))).body).toMatchObject({ ok: true, more: true });
    let s = r.desk.state();
    expect(s).toMatchObject({ status: "watching", problem: null, revokedAt: null, account: before });
    s = await (async () => {
      await r.desk.onEvents([pushEvent("opened", 901)]);
      await r.desk.tick();
      return r.desk.state();
    })();
    expect(s.journal.find((e) => e.ticketId.includes("tk:901:opened"))).toMatchObject({ state: "skipped" });
    const second = await build(r, LIMITS);
    expect(second.body.more).toBeUndefined();
    expect((await submit(r, second)).body).toMatchObject({ ok: true });
    s = r.desk.state();
    expect(s.account).toMatchObject({ usdcDailyCapUsd: 100, perSwapMaxUsd: 40 });
    expect(s.limitsChange).toBe(null);
  });

  it("two tabs build step 2: the first lands; the second, sent after a later change landed, is refused (never two buy permissions)", async () => {
    const r = await breakout();
    r.w.twoStepChanges = true;
    expect((await submit(r, await build(r, LIMITS))).body).toMatchObject({ more: true });
    const tabA = await build(r, LIMITS);
    const tabB = await build(r, LIMITS);
    expect((await submit(r, tabA)).body).toMatchObject({ ok: true });
    r.w.twoStepChanges = false;
    expect((await submit(r, await build(r, { kind: "limits", usdcDailyCapUsd: 60, perSwapMaxUsd: 20 }))).body).toMatchObject({ ok: true }); // a later one-step change
    const recorded = r.desk.state().account!.buyPolicy;
    const sent = sentOf(r, "limits").length;
    const late = await submit(r, tabB);
    expect(late.status).toBe(409);
    expect(late.body).toEqual({ error: "Not sent: the account changed since this was built (another change landed first). Nothing left your wallet; start again.", notSent: true });
    expect(sentOf(r, "limits")).toHaveLength(sent);
    expect(r.desk.state().account!.buyPolicy).toBe(recorded);
  });

  it("a one-step change built before another landed: refused at the send; a plan's token change too", async () => {
    const r = await plan();
    const old = await build(r, LIMITS);
    expect((await submit(r, await build(r, TOKENS))).body).toMatchObject({ ok: true });
    expect((await submit(r, old)).body).toMatchObject({ notSent: true });
    const oldTokens = await build(r, { kind: "tokens", buyMints: [OTHER_MINT] });
    expect((await submit(r, await build(r, { ...LIMITS, usdcDailyCapUsd: 90 }))).body).toMatchObject({ ok: true });
    expect((await submit(r, oldTokens)).body).toMatchObject({ notSent: true });
  });

  it("finishing a half-done change after the wallet left the allowlist, or after a new warning wording: allowed (it is the way back to buying)", async () => {
    const r = await breakout();
    r.w.twoStepChanges = true;
    expect((await submit(r, await build(r, LIMITS))).body).toMatchObject({ more: true });
    r.following.v = false;
    const d = JSON.parse(r.store.get("desk")!);
    r.store.put("desk", JSON.stringify({ ...d, accepted: { at: d.accepted.at, version: ACCEPT_VERSION - 1 } }));
    expect((await build(r, { ...LIMITS, usdcDailyCapUsd: 90 })).status).toBe(409); // other numbers: still refused
    const finish = await build(r, LIMITS);
    expect(finish.status, JSON.stringify(finish.body)).toBe(200);
    expect((await submit(r, finish)).body).toMatchObject({ ok: true });
    expect(r.desk.state().account).toMatchObject({ usdcDailyCapUsd: 100, perSwapMaxUsd: 40 });
    // A new change, though: refused (off the list).
    expect((await build(r, { ...LIMITS, usdcDailyCapUsd: 90 })).status).toBe(403);
  });
});

describe("a limits change whose end isn't known: failed, or expired", () => {
  it("found failed: cleared, the account as it was, a new change can start", async () => {
    const r = await breakout();
    const before = r.desk.state().account!;
    r.w.sendPlan = ["lost"];
    expect((await submit(r, await build(r, LIMITS))).status).toBe(202);
    r.w.landed.set(r.w.sent.at(-1)!.signature, false);
    r.w.clock += 61_000;
    await r.desk.tick();
    expect(r.desk.state().account).toEqual(before);
    expect(r.desk.state().pendingChange).toBe(null);
    expect((await build(r, LIMITS)).status).toBe(200);
  });
  it("never found for 30 minutes: cleared, the account as it was", async () => {
    const r = await breakout();
    const before = r.desk.state().account!;
    r.w.sendPlan = ["lost"];
    expect((await submit(r, await build(r, LIMITS))).status).toBe(202);
    expect(r.desk.state().pendingChange).toBe("limits");
    r.w.clock += 29 * 60_000;
    await r.desk.tick();
    expect(r.desk.state().pendingChange).toBe("limits");
    r.w.clock += 2 * 60_000;
    await r.desk.tick();
    expect(r.desk.state().pendingChange).toBe(null);
    expect(r.desk.state().account).toEqual(before);
  });
});

describe("after a revoke, a permission still live", () => {
  it("is a problem, never 'revoked': the page keeps offering Remove the key", async () => {
    const r = await breakout();
    await revoke(r);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
    // A stale create naming the trading key lands after the revoke.
    const extra = "FHDGCeFRLrpg86iV9nyJkyVV2Sw94xTanPe1wEGEBbeM";
    r.w.permissions.set(r.desk.state().account!.vault, [{ address: extra, namesKey: true, ownerRent: true }]);
    r.w.clock += 61 * 60_000;
    await r.desk.tick();
    const s = r.desk.state();
    expect(s).toMatchObject({ status: "problem", revokedAt: null, revoked: false, revoking: true });
    expect(s.problem).toBe(`${REVOKE_LEFT_WORDS} ${otherPermission(extra, 3)}`);
    // Revoking again removes it, and a read confirms the account revoked.
    await revoke(r);
    expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
  });
});

describe("smaller", () => {
  it("the chain's refusal of a change reaches the owner as a plain 409 with its words", async () => {
    const r = await breakout((w) => {
      const c = w.chain();
      return wrapped(w, { ownerAction: async (o) => (o.kind === "limits" ? Promise.reject(new Error("the account already has a newer buy permission than the one on record (X): nothing was built, so there are never two")) : c.ownerAction(o)) });
    });
    const b = await build(r, LIMITS);
    expect(b.status).toBe(409);
    expect(b.body).toEqual({ error: "the account already has a newer buy permission than the one on record (X): nothing was built, so there are never two", notSent: true });
  });
  it("the limits notes are never buys (no side)", async () => {
    const r = await breakout();
    r.w.twoStepChanges = true;
    await submit(r, await build(r, LIMITS));
    await submit(r, await build(r, LIMITS));
    const notes = r.desk.state().journal.filter((e) => e.ticketId.startsWith("note:limits:"));
    expect(notes).toHaveLength(2);
    expect(notes.every((e) => e.side === null && e.usd === null)).toBe(true);
  });
});

describe("a step 2 sent with no known end, then a revoke that lands first, then the step 2 lands", () => {
  // The fake chain knows the create's permission once it lands (it names the trading key): read() reports it, and the
  // second revoke removes it.
  const lateCreate = (_live: { marker: string | null; cleared: boolean }) => (w: FakeDeskWorld) => w.chain();
  const cases: [string, (live: { marker: string | null; cleared: boolean }) => Promise<Rig>, (r: Rig) => Record<string, unknown>, string][] = [
    [
      "Breakout, limits",
      async (live) => {
        const r = await breakout(lateCreate(live));
        r.w.twoStepChanges = true;
        return r;
      },
      () => LIMITS,
      "limits",
    ],
    ["a plan, tokens", (live) => plan([BREAKOUT_MINT], lateCreate(live)), () => ({ kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT, ...EXTRA.slice(0, 3)] }), "tokens"],
  ];
  for (const [name, make, change, action] of cases)
    it(`${name}: the desk looks every minute until it is settled, then reports the live permission; a second revoke clears it`, async () => {
      const live = { marker: null as string | null, cleared: false };
      const r = await make(live);
      expect((await submit(r, await build(r, change(r)))).body).toMatchObject({ ok: true, more: true }); // step 1 landed
      const step2 = await build(r, change(r));
      r.w.sendPlan = ["lost"];
      expect((await submit(r, step2)).status).toBe(202); // step 2 sent, end unknown
      const create = sentOf(r, action).at(-1)!;
      expect(create.effect).toMatchObject({ part: "create" });
      live.marker = create.effect!.marker!;
      await revoke(r); // lands first
      expect(r.desk.state().problem).toBe(REVOKED_WORDS);
      // Revoked, but a change is still pending: the next pass comes within a minute, not an hour.
      let next = await r.desk.tick();
      expect(next.next! - r.w.clock).toBe(DESK_PASS_MS);
      // Then the create lands.
      r.w.landed.set(create.signature, true);
      r.w.apply(create.effect);
      r.w.clock += DESK_PASS_MS;
      next = await r.desk.tick();
      const s = r.desk.state();
      expect(s.status).toBe("problem");
      expect(s.revokedAt).toBe(null);
      expect(s.problem).toBe(`${REVOKE_LEFT_WORDS} ${otherPermission(live.marker, 3)}`);
      expect(s.account!.buyPolicy).not.toBe(live.marker); // never recorded
      // Settled, but a permission is live, so not revoked: still every minute.
      expect(next.next! - r.w.clock).toBe(DESK_PASS_MS);
      // A second revoke removes it (the new Revoke takes every live permission): confirmed revoked by the read after it,
      // and then hourly.
      await revoke(r);
      expect(r.desk.state()).toMatchObject({ revoked: true, problem: REVOKED_WORDS });
      expect(r.desk.state().revokedAt).not.toBe(null);
      r.w.clock += DESK_PASS_MS;
      next = await r.desk.tick();
      expect(next.next! - r.w.clock).toBe(REVOKED_PASS_MS);
    });

  it("a revoked desk with nothing pending stays hourly", async () => {
    const r = await breakout();
    await revoke(r);
    const next = await r.desk.tick();
    expect(next.next! - r.w.clock).toBe(REVOKED_PASS_MS);
  });
});
