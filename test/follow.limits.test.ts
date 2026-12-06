// Owner action "limits" on the desk, both features: build, the wallet signs, the desk confirms it landed and only then
// stores the account the chain gave (the new buy permission and limits); the owner's settings re-clamped (lowered,
// never raised) with a plain journal line; the one- and two-step paths; a change whose end isn't known; no buys while
// one is under way (sells go on); never a token change and a limits change together; the refusals; a missing buy
// permission half way through not read as revoked; and the desk's own 24-hour count untouched by the new permission's
// fresh on-chain day.
import { describe, expect, it } from "vitest";
import { getBase58Decoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowEvent, type FollowRule } from "../src/core/follow/contract";
import { Desk, type DeskStore } from "../src/core/follow/desk";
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

type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey; following: { v: boolean } };
/** A Breakout owner with a set-up, funded ($100) account: $25 a swap and $50 a day on chain. */
async function breakout(): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const store = new MapStore();
  const owner = await newKey();
  const following = { v: true };
  const desk = new Desk(store, w, w.chain(), owner.address, { following: () => following.v });
  expect((await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE)).status).toBe(200);
  const { last } = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
  expect(last.status, JSON.stringify(last.body)).toBe(200);
  await desk.tick();
  return { w, desk, store, owner, following };
}
const EXTRA = Array.from({ length: 6 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(60 + i)));
/** A plan with `buyMints` (more than four take two steps in the fake chain), $25 a swap and $50 a day on chain. */
async function plan(buyMints: string[] = [BREAKOUT_MINT]): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  w.prices_[OTHER_MINT] = 2;
  const store = new MapStore();
  const owner = await newKey();
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const { last } = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints } as never);
  expect(last.status, JSON.stringify(last.body)).toBe(200);
  await desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false });
  await desk.tick();
  return { w, desk, store, owner, following: { v: true } };
}
const sign = (r: Rig, t: unknown) => signWire(t as string, r.owner);
async function change(r: Rig, usdcDailyCapUsd: unknown, perSwapMaxUsd: unknown) {
  const a = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd, perSwapMaxUsd });
  if (a.status !== 200) return { prepared: a, sent: null };
  return { prepared: a, sent: await r.desk.submitOwnerAction(a.body.actionId, await sign(r, a.body.transaction)) };
}
const swaps = (w: FakeDeskWorld) => w.sent.map((x) => x.effect).filter((e) => e?.kind === "swap");
const limitsNotes = (r: Rig) => r.desk.state().journal.filter((e) => e.ticketId.startsWith("note:limits:")).map((e) => e.why);
async function push(r: Rig, ...events: FollowEvent[]) {
  await r.desk.onEvents(events);
  await r.desk.tick();
  return r.desk.state();
}
async function addRule(r: Rig, shape: unknown) {
  const p = await r.desk.previewRule({ rule: shape });
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  return ((await r.desk.saveRule(p.body.previewId)).body.rule as FollowRule).id;
}
const BUY_BRK = { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 10 }, once: true };

describe("Breakout: changing the on-chain limits", () => {
  it("raises them in one step: stored only once it landed, settings left as they were, a plain journal line, copies go on", async () => {
    const r = await breakout();
    const before = r.desk.state();
    const a = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 100, perSwapMaxUsd: 40 });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.more).toBeUndefined();
    expect(r.desk.state().account).toEqual(before.account); // nothing changes before it lands
    const sent = await r.desk.submitOwnerAction(a.body.actionId, await sign(r, a.body.transaction));
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ ok: true, confirmed: true });
    const s = r.desk.state();
    expect(s.account).toEqual({ ...before.account!, usdcDailyCapUsd: 100, perSwapMaxUsd: 40, buyPolicy: s.account!.buyPolicy });
    expect(s.account!.buyPolicy).not.toBe(before.account!.buyPolicy);
    expect(s.settings).toEqual(before.settings); // raising raises nothing
    expect(s.status).toBe("watching");
    expect(s.limitsChange).toBe(null);
    expect(limitsNotes(r)).toEqual(["Your account's limits on chain are now $40.00 a swap and $100.00 a day (they were $25.00 and $50.00). Your own settings were not changed: raise them in Settings for bigger buys."]);
    // Settings may now go up to the new limits, and a copy buys as before.
    expect((await r.desk.setSettings({ ...s.settings, perTradeUsd: 40, perDayUsd: 100 })).body.settings).toMatchObject({ perTradeUsd: 40, perDayUsd: 100 });
    const after = await push(r, pushEvent("opened", 300, { traderPaidUsd: 100 }));
    expect(after.journal.find((e) => e.ticketId.includes("tk:300:opened") && e.side === "buy")).toMatchObject({ state: "landed", usd: 40 });
  });

  it("lowering them lowers the settings above them, and says which", async () => {
    const r = await breakout();
    await r.desk.setSettings({ perTradeUsd: 20, sharePct: null, minUsd: 3, maxOpenUsd: 60, perDayUsd: 40, paused: false });
    const { sent } = await change(r, 10, 2);
    expect(sent!.status).toBe(200);
    const s = r.desk.state();
    expect(s.account).toMatchObject({ usdcDailyCapUsd: 10, perSwapMaxUsd: 2 });
    expect(s.settings).toEqual({ perTradeUsd: 2, sharePct: null, minUsd: 2, maxOpenUsd: 60, perDayUsd: 10, paused: false });
    expect(limitsNotes(r)).toEqual(["Your account's limits on chain are now $2.00 a swap and $10.00 a day (they were $25.00 and $50.00). Your own settings were lowered to fit: each buy $20.00 to $2.00, the smallest buy $3.00 to $2.00, the most bought a day $40.00 to $10.00."]);
  });

  it("the desk's own 24-hour count is not reset by the new permission's fresh day on chain", async () => {
    const r = await breakout(); // settings: $5 a buy, $15 a day
    for (const seq of [400, 401, 402]) await push(r, pushEvent("opened", seq));
    expect(swaps(r.w).filter((e) => e!.side === "buy")).toHaveLength(3); // $15: the day is used
    expect((await change(r, 100, 40)).sent!.status).toBe(200);
    const s = await push(r, pushEvent("opened", 403));
    expect(swaps(r.w).filter((e) => e!.side === "buy")).toHaveLength(3);
    expect(s.journal.find((e) => e.ticketId.includes("tk:403:opened"))).toMatchObject({ state: "skipped" });
  });

  it("refuses: outside the bounds, the same numbers, before the warning is accepted, off the allowlist, after a revoke", async () => {
    const r = await breakout();
    const err = async (cap: unknown, swap: unknown) => {
      const a = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: cap, perSwapMaxUsd: swap });
      return [a.status, a.body.error];
    };
    expect(await err(50, 25)).toEqual([400, "these are already the account's limits: nothing to change"]);
    expect(await err(1_001, 25)).toEqual([400, "the daily cap must be between $1 and $1,000"]);
    expect(await err(500, 251)).toEqual([400, "the most per swap must be between $1 and $250"]);
    expect(await err(10, 0.5)).toEqual([400, "the most per swap must be between $1 and $250"]);
    expect(await err(10, 11)).toEqual([400, "the most per swap can't be more than the daily cap"]);
    expect(await err(10.001, 5)).toEqual([400, "use whole cents (at most two digits after the point)"]);
    expect(await err("10", 5)).toEqual([400, "give the new daily cap and the most per swap, in dollars"]);
    expect(await err(undefined, undefined)).toEqual([400, "give the new daily cap and the most per swap, in dollars"]);
    // A new wording to accept.
    const d = JSON.parse(r.store.get("desk")!);
    r.store.put("desk", JSON.stringify({ ...d, accepted: { at: d.accepted.at, version: ACCEPT_VERSION - 1 } }));
    expect(await err(100, 40)).toEqual([409, "accept the Danger Zone warning first"]);
    r.store.put("desk", JSON.stringify(d));
    // Taken off the allowlist.
    r.following.v = false;
    expect(await err(100, 40)).toEqual([403, "Following Breakout is no longer open to this wallet, so its limits can't be changed. Your sales and withdrawals go on."]);
    r.following.v = true;
    // Revoked.
    const rv = await r.desk.prepareOwnerAction({ kind: "revoke" });
    expect((await r.desk.submitOwnerAction(rv.body.actionId, await sign(r, rv.body.transaction))).status).toBe(200);
    expect(await err(100, 40)).toEqual([409, "This account's permissions were revoked: nothing can trade from it again, so its limits can't be changed."]);
    expect(r.w.sent.filter((x) => x.effect?.action === "limits")).toHaveLength(0);
  });

  it("allowed while stopped or paused (both safe states), and the stop and pause stay as they were", async () => {
    const r = await breakout();
    await r.desk.setSettings({ paused: true });
    const st = await r.desk.prepareOwnerAction({ kind: "stop" });
    expect((await r.desk.submitOwnerAction(st.body.actionId, await sign(r, st.body.transaction))).status).toBe(200);
    expect(r.desk.state().status).toBe("stopped");
    expect((await change(r, 100, 40)).sent!.status).toBe(200);
    const s = r.desk.state();
    expect(s.status).toBe("stopped");
    expect(s.settings.paused).toBe(true);
    expect(s.account).toMatchObject({ usdcDailyCapUsd: 100, perSwapMaxUsd: 40 });
  });

  it("a change whose end isn't known: no buys and no new change until Solana says, then stored and settings clamped", async () => {
    const r = await breakout();
    const before = r.desk.state().account!;
    const a = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 20, perSwapMaxUsd: 4 });
    r.w.sendPlan = ["lost"];
    expect((await r.desk.submitOwnerAction(a.body.actionId, await sign(r, a.body.transaction))).status).toBe(202);
    expect(r.desk.state().account).toEqual(before);
    expect((await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 30, perSwapMaxUsd: 4 })).body.error).toBe("the last limits change was sent and its end isn't known yet: try again in a minute");
    // A Breakout buy meanwhile: skipped, plainly.
    let s = await push(r, pushEvent("opened", 500));
    expect(s.journal.find((e) => e.ticketId.includes("tk:500:opened"))).toMatchObject({ state: "skipped", why: "your account's limits are being changed: no buys until the new buy permission is in place; sells and backstops go on" });
    // It did land after all.
    const last = r.w.sent.at(-1)!;
    r.w.landed.set(last.signature, true);
    r.w.apply(last.effect);
    r.w.clock += 61_000;
    await r.desk.tick();
    s = r.desk.state();
    expect(s.account).toMatchObject({ usdcDailyCapUsd: 20, perSwapMaxUsd: 4 });
    expect(s.account!.buyPolicy).not.toBe(before.buyPolicy);
    expect(s.settings).toMatchObject({ perTradeUsd: 4, perDayUsd: 15 });
    expect(s.status).toBe("watching");
  });

  it("a change that failed on chain changes nothing", async () => {
    const r = await breakout();
    const before = r.desk.state();
    const a = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 20, perSwapMaxUsd: 4 });
    r.w.sendPlan = ["fail"];
    const sent = await r.desk.submitOwnerAction(a.body.actionId, await sign(r, a.body.transaction));
    expect(sent.body).toMatchObject({ ok: false });
    expect(r.desk.state().account).toEqual(before.account);
    expect(r.desk.state().settings).toEqual(before.settings);
  });
});

describe("a plan: changing the on-chain limits", () => {
  it("one step with a short list: the plan keeps its tokens", async () => {
    const r = await plan([BREAKOUT_MINT, OTHER_MINT]);
    const { sent } = await change(r, 80, 30);
    expect(sent!.status).toBe(200);
    expect(r.desk.planState(true).account).toMatchObject({ usdcDailyCapUsd: 80, perSwapMaxUsd: 30, buyMints: [BREAKOUT_MINT, OTHER_MINT] });
    expect((await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 101, perSwapMaxUsd: 30 })).body.error).toBe("the daily cap must be between $1 and $100 while plans are in beta");
  });

  it("two steps with a long list: half done is not a problem or a revoke, no buys meanwhile (sells go on), only the same numbers finish it, no token change meanwhile", async () => {
    const r = await plan([BREAKOUT_MINT, OTHER_MINT, ...EXTRA.slice(0, 3)]);
    await addRule(r, BUY_BRK);
    await r.desk.tick();
    await r.desk.tick(); // a $10 BRK holding
    const before = r.desk.planState(true).account!;
    const first = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 40, perSwapMaxUsd: 20 });
    expect(first.body.more).toBe(true);
    const sent1 = await r.desk.submitOwnerAction(first.body.actionId, await sign(r, first.body.transaction));
    expect(sent1.body).toMatchObject({ ok: true, more: true });
    let s = r.desk.planState(true);
    expect(s.account).toEqual(before);
    expect(s.limitsChange).toMatchObject({ usdcDailyCapUsd: 40, perSwapMaxUsd: 20 });
    expect(s.status).toBe("running");
    expect(s.problem).toBe(null);
    expect(s.revokedAt).toBe(null);
    expect(limitsNotes(r)).toEqual(["Step 1 of 2 of your limits change landed (the old buy permission is removed). Sign step 2 with the same numbers to put the new one in place; no buys until then, sells go on."]);
    // Different numbers, or a token change, now: refused; the half-done change stays.
    const other = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 40, perSwapMaxUsd: 10 });
    expect(other.status).toBe(409);
    expect(other.body.error).toBe("a limits change is half done: finish it first with the same numbers ($20.00 a swap, $40.00 a day); no buys until it is");
    expect((await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT] })).body.error).toBe("a change of the plan's limits is under way: finish it first, then change the tokens");
    // No buys meanwhile; a rule that sells still sells.
    await addRule(r, { ...BUY_BRK, action: { kind: "buy", usd: 3 } });
    await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 60_000).toISOString() }, action: { kind: "sell", sharePct: 50 }, once: true });
    r.w.clock += 60_000;
    await r.desk.tick();
    await r.desk.tick();
    s = r.desk.planState(true);
    expect(s.journal.filter((e) => e.side === "buy" && e.state === "skipped").map((e) => e.why)).toContain("the plan's limits are being changed: no buys until the new buy permission is in place; sells go on");
    expect(swaps(r.w).filter((e) => e!.side === "buy")).toHaveLength(1);
    expect(swaps(r.w).filter((e) => e!.side === "sell")).toHaveLength(1);
    expect(s.status).toBe("running");
    // The same numbers finish it.
    const second = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 40, perSwapMaxUsd: 20 });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.more).toBeUndefined();
    expect((await r.desk.submitOwnerAction(second.body.actionId, await sign(r, second.body.transaction))).status).toBe(200);
    s = r.desk.planState(true);
    expect(s.limitsChange).toBe(null);
    expect(s.account).toEqual({ ...before, usdcDailyCapUsd: 40, perSwapMaxUsd: 20, buyPolicy: s.account!.buyPolicy });
    expect(s.account!.buyPolicy).not.toBe(before.buyPolicy);
    expect(limitsNotes(r)[0]).toBe("Your account's limits on chain are now $20.00 a swap and $40.00 a day (they were $25.00 and $50.00). Your own settings were not changed: raise them in Settings for bigger buys.");
    expect(s.settings).toMatchObject({ perTradeUsd: 10, perDayUsd: 30 }); // under the new limits: unchanged
  });

  it("a token change half done blocks a limits change, and the other way round when built before", async () => {
    const r = await plan([BREAKOUT_MINT]);
    const list = [BREAKOUT_MINT, OTHER_MINT, ...EXTRA.slice(0, 3)];
    const t1 = await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: list });
    // A limits change built before the token change was sent: refused at the send, nothing left the wallet.
    const lim = await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 40, perSwapMaxUsd: 20 });
    expect(lim.status).toBe(200);
    expect((await r.desk.submitOwnerAction(t1.body.actionId, await sign(r, t1.body.transaction))).body).toMatchObject({ ok: true, more: true });
    const late = await r.desk.submitOwnerAction(lim.body.actionId, await sign(r, lim.body.transaction));
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ notSent: true });
    expect((await r.desk.prepareOwnerAction({ kind: "limits", usdcDailyCapUsd: 40, perSwapMaxUsd: 20 })).body.error).toBe("a change of the plan's tokens is under way: finish it first, then change the limits");
  });
});
