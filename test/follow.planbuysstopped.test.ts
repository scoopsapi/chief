// PLAN_BUYS_STOPPED: the Worker's one setting that stops new buys for every plan (planOpen.ts planBuysStopped, desk.ts
// buy). With it on, a plan's rule buy is refused before anything is read, built, signed or sent; the plan's rules that
// sell, and its money controls, go on; a Breakout desk never reads it. The plan page says so in place of "Running".
import { describe, expect, it } from "vitest";
import { FOLLOW_DEFAULTS, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, ACCEPT_PHRASE, ACCEPT_VERSION, type FollowRule, type FollowState, type PlanState } from "../src/core/follow/contract";
import { Desk, PLAN_BUYS_STOPPED_WHY, type DeskStore, type KeyRing } from "../src/core/follow/desk";
import { planKeyRing } from "../src/core/follow/planKey";
import { planBuysStopped } from "../src/core/follow/planOpen";
import { USDC_MINT } from "../src/core/jupiter";
import { PLAN_BUYS_STOPPED_LINE, planQuietProblem, planState } from "../src/web/ui/danger/PlanChapter";
import { planTileStatus, toneOf } from "../src/web/ui/danger/DangerZone";
import { BREAKOUT_MINT, FakeDeskWorld, pushEvent, setUpOneByOne, testWrapSecret } from "./e2e/support/follow";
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

describe("PLAN_BUYS_STOPPED, the setting", () => {
  it("stops buys only when it is exactly 1 (spaces around it allowed); unset or anything else, plans buy", () => {
    for (const v of ["1", " 1", "1 ", "\t1\n"]) expect(planBuysStopped(v), JSON.stringify(v)).toBe(true);
    for (const v of [undefined, "", "0", "true", "yes", "11", "1,", "on"]) expect(planBuysStopped(v), JSON.stringify(v)).toBe(false);
  });
});

type Rig = { w: FakeDeskWorld; desk: Desk; owner: TestKey; stopped: { v: boolean }; signed: string[] };
/** A set-up, funded ($100) plan whose trading key's signatures are counted; the switch starts off. */
async function rig(): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const stopped = { v: false };
  const signed: string[] = [];
  const ring = planKeyRing(store, testWrapSecret(), owner.address);
  const counted = async (k: Awaited<ReturnType<KeyRing["current"]>>) => k && { ...k, sign: (wire: string) => (signed.push(wire), k.sign(wire)) };
  const keys: KeyRing = { current: async () => counted(await ring.current()), ensure: async () => (await counted(await ring.ensure()))! };
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys, planOpen: () => true, buysStopped: () => stopped.v });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [BREAKOUT_MINT] });
  await desk.setSettings({ ...FOLLOW_DEFAULTS, perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false });
  await desk.tick();
  return { w, desk, owner, stopped, signed };
}
async function addRule(r: Rig, shape: unknown) {
  const p = await r.desk.previewRule({ rule: shape });
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  const s = await r.desk.saveRule(p.body.previewId);
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return (s.body.rule as FollowRule).id;
}
const ruleRows = (s: FollowState, id: string) => s.journal.filter((e) => e.ruleId === id);
const swaps = (w: FakeDeskWorld) => w.sent.map((x) => x.effect).filter((e) => e?.kind === "swap");
const BUY = { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 6 }, once: false };

describe("a plan desk with new buys stopped for every plan", () => {
  it("refuses a rule's buy with the reason, and nothing is signed or sent", async () => {
    const r = await rig();
    r.stopped.v = true;
    const signedBefore = r.signed.length;
    const sentBefore = r.w.sent.length;
    const id = await addRule(r, BUY);
    await r.desk.tick();
    await r.desk.tick();
    const s = r.desk.state();
    expect(ruleRows(s, id).filter((e) => e.side === "buy").map((e) => [e.state, e.why, e.signature])).toEqual([["skipped", PLAN_BUYS_STOPPED_WHY, null]]);
    expect(PLAN_BUYS_STOPPED_WHY).toBe("Chief has stopped new buys for every plan: no rule buys; rules that sell keep running");
    expect(r.signed.length).toBe(signedBefore);
    expect(r.w.sent.length).toBe(sentBefore);
    expect(s.positions).toEqual([]);
    expect(r.desk.planState(true).buysStopped).toBe(true);
  });

  it("still sells: a stop-loss rule sells a holding the plan bought before the switch", async () => {
    const r = await rig();
    const buyId = await addRule(r, { ...BUY, action: { kind: "buy", usd: 10 }, once: true });
    await r.desk.tick();
    await r.desk.tick();
    const pos = r.desk.state().positions.find((p) => p.status === "open")!;
    expect(pos).toMatchObject({ costUsd: 10, heldRaw: "20000000" });
    expect((await r.desk.changeRule(buyId, "delete")).status).toBe(200);
    r.stopped.v = true;
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.prices_[BREAKOUT_MINT] = 0.38; // down 24%
    await r.desk.tick();
    await r.desk.tick();
    const s = r.desk.state();
    expect(ruleRows(s, id).find((e) => e.side === "sell")).toMatchObject({ state: "landed", action: "SELL_ALL" });
    expect(s.positions.find((p) => p.tradeSeq === pos.tradeSeq)!.status).toBe("closed");
    expect(swaps(r.w).map((e) => e!.side)).toEqual(["buy", "sell"]);
  });

  it("leaves the money controls open: a withdrawal is built for the owner to sign", async () => {
    const r = await rig();
    r.stopped.v = true;
    const w = await r.desk.prepareOwnerAction({ kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" });
    expect(w.status, JSON.stringify(w.body)).toBe(200);
  });

  it("a once buy rule that fires while it is on is skipped once and switches itself off: the buy is not made up later", async () => {
    const r = await rig();
    r.stopped.v = true;
    const id = await addRule(r, { ...BUY, once: true });
    await r.desk.tick();
    await r.desk.tick();
    r.stopped.v = false;
    await r.desk.tick();
    await r.desk.tick();
    const s = r.desk.state();
    expect(ruleRows(s, id).filter((e) => e.side === "buy").map((e) => [e.state, e.why])).toEqual([["skipped", PLAN_BUYS_STOPPED_WHY]]);
    expect(s.rules.find((x) => x.id === id)).toMatchObject({ active: false });
    expect(swaps(r.w)).toHaveLength(0);
  });

  it("with the switch off, the same rule buys as before", async () => {
    const r = await rig();
    const id = await addRule(r, BUY);
    await r.desk.tick();
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).find((e) => e.side === "buy")).toMatchObject({ state: "landed", usd: 6 });
    expect(r.signed.length).toBeGreaterThan(0);
    expect(r.desk.planState(true).buysStopped).toBe(false);
  });
});

describe("a Breakout desk", () => {
  it("copies a buy even when given the switch on: it never reads it", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const desk = new Desk(new MapStore(), w, w.chain(), owner.address, { kind: "breakout", buysStopped: () => true });
    expect((await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE)).status).toBe(200);
    await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
    await desk.tick();
    await desk.onEvents([pushEvent("opened", 100)]);
    await desk.tick();
    expect(desk.state().journal.find((e) => e.side === "buy")).toMatchObject({ action: "BUY", state: "landed", usd: 5 });
  });
});

describe("the plan page's state line", () => {
  const base = { status: "running", account: { vault: "v" }, problem: null, revoked: false, revokedAt: null } as unknown as PlanState;
  it("says new buys are stopped only while the switch is on, in place of Running", () => {
    expect(planState({ ...base, buysStopped: true })).toEqual({ head: "Sells only", tone: "paused", text: PLAN_BUYS_STOPPED_LINE });
    expect(PLAN_BUYS_STOPPED_LINE).toBe("Chief has stopped new buys for every plan. Buys skipped while this is on are not made up later. Rules that sell still run, and you can withdraw under Manage.");
    expect(planState({ ...base, buysStopped: false })?.head).toBe("Running");
    expect(planState(base)?.head).toBe("Running");
    // The owner's own pause and an on-chain stop read as before.
    expect(planState({ ...base, status: "paused", buysStopped: true })?.head).toBe("Paused");
    expect(planState({ ...base, status: "stopped", buysStopped: true })?.head).toBe("Stopped");
  });

  it("keeps a running plan's problem notice while it says Sells only", () => {
    const problem = "the desks' daily Solana allowance is used up";
    expect(planQuietProblem({ ...base, buysStopped: true, problem })).toBe(problem);
    expect(planQuietProblem({ ...base, buysStopped: false, problem })).toBe(problem);
    expect(planQuietProblem({ ...base, buysStopped: true })).toBeNull();
    // The other states say their problem in the state line itself, as before.
    expect(planQuietProblem({ ...base, status: "paused", buysStopped: true, problem })).toBeNull();
  });
});

describe("the Danger Zone overview's plan tile", () => {
  const base = { status: "running", open: true, account: { vault: "v" }, problem: null, revoked: false, revokedAt: null } as unknown as PlanState;
  it("says Sells only in the paused tone while buys are stopped, Running in the live tone otherwise", () => {
    expect(planTileStatus({ ...base, buysStopped: true })).toBe("Sells only");
    expect(toneOf("Sells only")).toBe("paused");
    expect(planTileStatus({ ...base, buysStopped: false })).toBe("Running");
    expect(toneOf("Running")).toBe("live");
    expect(planTileStatus({ ...base, status: "paused", buysStopped: true })).toBe("Paused");
    expect(planTileStatus({ ...base, status: "not_set_up", account: null, open: false, buysStopped: true })).toBe("Closed during the beta");
    expect(planTileStatus(null)).toBe("Not available right now");
  });
});
