// The redesign's server pieces on the desk: Add money (owner action "deposit") for Breakout and plans, checked like
// every owner action; put in / taken out / now worth, with deposits and withdrawals never counted as gains; the plan's
// beta limit counting everything put in (deposits under way included); and the plan account cap (seats).
import { describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, BREAKOUT_MAX_PUT_IN_USD, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_MAX_DEPOSIT_USD, PLAN_SEAT_HOLD_MS, PLANS_FULL, PLANS_FULL_NOT_SENT } from "../src/core/follow/contract";
import { Desk, TOKEN_REFUSAL_KEEP_S, type DeskStore } from "../src/core/follow/desk";
import { fakeEffect } from "../src/core/follow/fakeChain";
import { planKeyRing } from "../src/core/follow/planKey";
import { claimSeat, liveSeats, planAccountCap, type PlanSeats } from "../src/core/follow/planOpen";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, GOOD_MARKET, mintData, OTHER_MINT, pushEvent, setUpOneByOne, testWrapSecret } from "./e2e/support/follow";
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
type Seat = { room(): Promise<boolean>; claim(): Promise<boolean>; confirm(): Promise<void>; release(): Promise<void> };
type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey; following: { v: boolean } };
const usdc = (usd: number) => BigInt(Math.round(usd * 1e6));

async function breakout(o: { depositUsd?: number } = {}): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const following = { v: true };
  const desk = new Desk(store, w, w.chain(), owner.address, { following: () => following.v });
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  const amounts = { depositUsd: o.depositUsd ?? 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 };
  expect((await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), amounts)).last.status).toBe(200);
  w.setBal(owner.address, USDC_MINT, usdc(1_000));
  await desk.tick();
  return { w, desk, store, owner, following };
}
async function plan(o: { depositUsd?: number; seat?: Seat } = {}): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  w.prices_[OTHER_MINT] = 2;
  const owner = await newKey();
  const store = new MapStore();
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true, ...(o.seat ? { planSeat: o.seat } : {}) });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const amounts = { depositUsd: o.depositUsd ?? 60, usdcDailyCapUsd: 20, perSwapMaxUsd: 10, buyMints: [BREAKOUT_MINT] };
  expect((await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), amounts)).last.status).toBe(200);
  w.setBal(owner.address, USDC_MINT, usdc(1_000));
  await desk.tick();
  return { w, desk, store, owner, following: { v: true } };
}
async function act(r: Rig, body: Parameters<Desk["prepareOwnerAction"]>[0], sendAs: "ok" | "lost" | "fail" = "ok") {
  const a = await r.desk.prepareOwnerAction(body);
  if (a.status !== 200) return { prepared: a, done: null };
  r.w.sendPlan.push(sendAs);
  const done = await r.desk.submitOwnerAction(a.body.actionId, await signWire(a.body.transaction as string, r.owner));
  return { prepared: a, done };
}
const money = (r: Rig) => r.desk.state().money!;
const deposit = (usd: number) => ({ kind: "deposit", amountRaw: usdc(usd).toString() });

describe("Add money", () => {
  it("Breakout: the owner's USDC goes into the vault, journaled as a deposit, counted as put in and never as a gain", async () => {
    const r = await breakout();
    expect(money(r)).toMatchObject({ putInUsd: 100, takenOutUsd: 0, nowUsd: 100, gainUsd: 0, estimated: false });
    const { prepared, done } = await act(r, deposit(50));
    expect(prepared.status, JSON.stringify(prepared.body)).toBe(200);
    // The transaction is the owner's: paid by the owner wallet, moving USDC from it into this vault only.
    const e = fakeEffect(prepared.body.transaction as string)!;
    expect(e).toMatchObject({ kind: "owner", action: "deposit", vault: r.desk.state().account!.vault, from: r.owner.address, amount: "50000000" });
    expect(done!.status, JSON.stringify(done!.body)).toBe(200);
    expect(r.w.bal(r.desk.state().account!.vault, USDC_MINT)).toBe(usdc(150));
    expect(r.w.bal(r.owner.address, USDC_MINT)).toBe(usdc(950));
    const s = r.desk.state();
    expect(s.money).toMatchObject({ putInUsd: 150, takenOutUsd: 0, nowUsd: 150, gainUsd: 0 });
    const row = s.journal.find((j) => j.transfer === "deposit")!;
    expect(row).toMatchObject({ state: "landed", usd: 50, side: null, action: "STORE", mint: USDC_MINT, signature: done!.body.signature });
    expect(row.why).toBe("You added $50.00 of USDC.");
    expect(s.transfers!.map((t) => [t.kind, t.usd, t.state])).toEqual([
      ["deposit", 100, "landed"],
      ["deposit", 50, "landed"],
    ]);
  });

  it("a gain stays the trading's: a copy that rose shows its gain before and after money is added and taken out", async () => {
    const r = await breakout();
    await r.desk.onEvents([pushEvent("opened", 700, { at: new Date(r.w.clock).toISOString() })]);
    await r.desk.tick();
    r.w.prices_[BREAKOUT_MINT] = 0.6; // up 20% from 0.5
    r.w.clock += 60_000;
    await r.desk.tick();
    const before = money(r).gainUsd!;
    expect(before).toBeGreaterThan(0);
    await act(r, deposit(40));
    expect(money(r).gainUsd).toBeCloseTo(before, 1);
    await act(r, { kind: "withdraw", mint: USDC_MINT, amountRaw: usdc(25).toString() });
    const m = money(r);
    expect(m).toMatchObject({ putInUsd: 140, takenOutUsd: 25 });
    expect(m.gainUsd).toBeCloseTo(before, 1);
    expect(r.desk.state().journal.find((j) => j.transfer === "withdrawal")).toMatchObject({ usd: 25, state: "landed", why: "You withdrew $25.00 of USDC to your wallet." });
  });

  it("a deposit sent with no known end shows as under way, counts toward the limit, and is put in once Solana says it landed", async () => {
    const r = await plan({ depositUsd: 60 });
    const { done } = await act(r, deposit(30), "lost");
    expect(done!.status).toBe(202);
    let s = r.desk.state();
    expect(s.money!.putInUsd).toBe(60); // not counted before it is known
    expect(s.journal.find((j) => j.transfer === "deposit")).toMatchObject({ state: "unknown", usd: 30 });
    expect(s.transfers!.at(-1)).toMatchObject({ kind: "deposit", state: "sent" });
    // Under way, it still takes room under the $100 beta limit: 60 + 30 + 20 is over.
    const over = await r.desk.prepareOwnerAction(deposit(20));
    expect(over.status).toBe(400);
    expect(over.body.roomUsd).toBe(10);
    // Solana says it landed: counted, the row settles.
    r.w.landed.set(done!.body.signature as string, true);
    r.w.clock += 5 * 60_000;
    await r.desk.tick();
    s = r.desk.state();
    expect(s.money!.putInUsd).toBe(90);
    expect(s.journal.filter((j) => j.transfer === "deposit")).toHaveLength(1);
    expect(s.journal.find((j) => j.transfer === "deposit")).toMatchObject({ state: "landed", usd: 30 });
    // A failed one counts for nothing and gives its room back.
    const failed = await act(r, deposit(5), "fail");
    expect(failed.done!.body.ok).toBe(false);
    expect(money(r).putInUsd).toBe(90);
    expect(r.desk.state().journal.find((j) => j.transfer === "deposit" && j.state === "failed")?.why).toBe("It failed on Solana: nothing moved.");
  });

  it("a deposit's journal row is never settled as a trade, even on a pass that only recovers (the Solana allowance used up)", async () => {
    const r = await plan({ depositUsd: 60 });
    const { done } = await act(r, deposit(30), "lost");
    r.w.landed.set(done!.body.signature as string, true);
    r.w.heliusLeft = false; // no scheduled reads: only the recovery of rows sent with no known end runs
    r.w.clock += 5 * 60_000;
    await r.desk.tick();
    const row = r.desk.state().journal.find((j) => j.transfer === "deposit")!;
    // Still the owner's deposit of $30 (settled later by the money record), never a "sale" worth the whole vault.
    expect(row).toMatchObject({ usd: 30, state: "unknown", side: null });
    expect(r.desk.state().positions).toEqual([]);
    r.w.heliusLeft = true;
    r.w.clock += 5 * 60_000;
    await r.desk.tick();
    expect(r.desk.state().journal.find((j) => j.transfer === "deposit")).toMatchObject({ usd: 30, state: "landed" });
    expect(money(r).putInUsd).toBe(90);
  });

  it("the plan's beta limit counts everything put in: the setup's deposit and every Add money", async () => {
    const r = await plan({ depositUsd: 60 });
    const tooMuch = await r.desk.prepareOwnerAction(deposit(41));
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error).toBe(`You can add at most $40.00 more: everything put in counts toward the $${PLAN_MAX_DEPOSIT_USD} limit while plans are in beta.`);
    expect((await act(r, deposit(40))).done!.status).toBe(200);
    expect(money(r).putInUsd).toBe(100);
    const full = await r.desk.prepareOwnerAction(deposit(1));
    expect(full.status).toBe(400);
    expect(full.body.error).toBe(`This account already has the most it may: $${PLAN_MAX_DEPOSIT_USD} put in while plans are in beta.`);
    // A withdrawal doesn't make room: the limit counts what was put in.
    await act(r, { kind: "withdraw", mint: USDC_MINT, amountRaw: usdc(50).toString() });
    expect((await r.desk.prepareOwnerAction(deposit(1))).status).toBe(400);
  });

  it("two tabs can't build past the limit: a deposit built and not yet sent holds its room", async () => {
    const r = await plan({ depositUsd: 60 });
    const first = await r.desk.prepareOwnerAction(deposit(30)); // tab 1 builds $30
    expect(first.status).toBe(200);
    const second = await r.desk.prepareOwnerAction(deposit(30)); // tab 2 asks for $30 more: only $10 is left
    expect(second.status).toBe(400);
    expect(second.body.roomUsd).toBe(10);
    expect((await r.desk.prepareOwnerAction(deposit(10))).status).toBe(200);
    // A built deposit that was never sent frees its room once it expires (BUILT_TTL_MS).
    r.w.clock += 11 * 60_000;
    expect((await r.desk.prepareOwnerAction(deposit(40))).status).toBe(200);
  });

  it("the limit is checked again as a deposit is sent: one that would go past it is refused, nothing sent", async () => {
    const r = await plan({ depositUsd: 60 });
    const a = await r.desk.prepareOwnerAction(deposit(30));
    // Meanwhile another $20 went out from elsewhere and isn't confirmed yet (as a second device would).
    const d = JSON.parse(r.store.get("desk")!);
    d.money.pending.push({ at: new Date(r.w.clock).toISOString(), kind: "deposit", usd: 20, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amountRaw: "20000000", signature: "x".repeat(88), state: "sent", usdPending: 20 });
    r.store.put("desk", JSON.stringify(d));
    const sent = r.w.sent.length;
    const done = await r.desk.submitOwnerAction(a.body.actionId, await signWire(a.body.transaction as string, r.owner));
    expect(done.status).toBe(409);
    expect(done.body).toMatchObject({ notSent: true });
    expect(done.body.error).toMatch(/^Not sent: with this, more than \$100 would be put in during the beta/);
    expect(r.w.sent.length).toBe(sent);
    expect(money(r).putInUsd).toBe(60);
  });

  it("Breakout's limit counts everything put in too", async () => {
    const r = await breakout({ depositUsd: BREAKOUT_MAX_PUT_IN_USD - 10 });
    expect((await r.desk.prepareOwnerAction(deposit(11))).status).toBe(400);
    expect((await r.desk.prepareOwnerAction(deposit(10))).status).toBe(200);
  });

  it("refused plainly, with nothing built: a revoked account, a wallet taken off Breakout's list, a new wording not yet accepted, under $1, more than the wallet holds", async () => {
    const r = await breakout();
    const sent = r.w.sent.length;
    expect((await r.desk.prepareOwnerAction(deposit(0.5))).body.error).toBe("add at least $1");
    r.w.setBal(r.owner.address, USDC_MINT, usdc(3));
    const short = await r.desk.prepareOwnerAction(deposit(5));
    expect(short).toMatchObject({ status: 400, body: { error: "your wallet doesn't hold that much USDC", notSent: true } });
    r.following.v = false;
    expect((await r.desk.prepareOwnerAction(deposit(2))).status).toBe(403);
    r.following.v = true;
    const d = JSON.parse(r.store.get("desk")!);
    r.store.put("desk", JSON.stringify({ ...d, accepted: { at: d.accepted.at, version: 0 } }));
    expect((await r.desk.prepareOwnerAction(deposit(2))).body.error).toBe("accept the Danger Zone warning first");
    r.store.put("desk", JSON.stringify({ ...d, revokedAt: new Date(r.w.clock).toISOString() }));
    expect((await r.desk.prepareOwnerAction(deposit(2))).status).toBe(409);
    expect(r.w.sent.length).toBe(sent);
    // None of it touches the money controls: a withdrawal still builds after a revoke.
    expect((await r.desk.prepareOwnerAction({ kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" })).status).toBe(200);
  });

  it("a signed copy that differs from what was built is never sent (matchesBuilt), and a mismatched copy never goes out", async () => {
    const r = await breakout();
    const a = await r.desk.prepareOwnerAction(deposit(10));
    const other = await r.desk.prepareOwnerAction(deposit(20));
    const swapped = await r.desk.submitOwnerAction(a.body.actionId, await signWire(other.body.transaction as string, r.owner));
    expect(swapped.status).toBe(403);
    expect(swapped.body.notSent).toBe(true);
    expect(r.w.sent.filter((x) => x.effect?.action === "deposit")).toHaveLength(0);
    // The one that was refused can't be sent later either (it was never marked used, but its copy must match exactly).
    const again = await r.desk.submitOwnerAction(a.body.actionId, await signWire(other.body.transaction as string, r.owner));
    expect(again.status).toBe(403);
    expect(money(r).putInUsd).toBe(100);
  });

  it("an account set up before deposits were recorded gets its exact setup deposit from Solana; estimated only until then", async () => {
    const r = await breakout({ depositUsd: 80 });
    const d = JSON.parse(r.store.get("desk")!);
    delete d.money;
    r.store.put("desk", JSON.stringify(d));
    // Before a pass looks it up: the first recorded value, marked estimated.
    expect(money(r)).toMatchObject({ putInUsd: 80, estimated: true });
    r.w.clock += 31 * 60_000;
    await r.desk.tick();
    // Read from the setup's first transaction: exact, and marked on the chart's record as the setup's deposit.
    expect(money(r)).toMatchObject({ putInUsd: 80, estimated: false, gainUsd: 0 });
    expect(r.desk.state().transfers!.map((t) => [t.kind, t.usd, t.signature])).toEqual([["deposit", 80, r.desk.state().account!.createdSignatures[0]]]);
    expect(r.desk.state().journal.filter((j) => j.transfer)).toEqual([]); // the setup's own steps are its journal
    const reads = r.w.setupDepositReads;
    await act(r, deposit(10));
    r.w.clock += 31 * 60_000;
    await r.desk.tick();
    expect(money(r)).toMatchObject({ putInUsd: 90, estimated: false });
    expect(r.w.setupDepositReads).toBe(reads); // looked up once
  });

  it("when Solana can't say, put in stays estimated from the first value, and it is looked for again at most once an hour", async () => {
    const r = await breakout({ depositUsd: 100 });
    const d = JSON.parse(r.store.get("desk")!);
    delete d.money;
    r.store.put("desk", JSON.stringify(d));
    r.w.sent = []; // Solana no longer finds the setup's transaction
    for (let i = 0; i < 2; i++) {
      r.w.clock += 31 * 60_000; // a pass that reads the chain, twice within the hour
      await r.desk.tick();
    }
    expect(money(r)).toMatchObject({ putInUsd: 100, estimated: true, gainUsd: 0 });
    expect(r.w.setupDepositReads).toBe(1);
    await act(r, deposit(10));
    expect(money(r)).toMatchObject({ putInUsd: 110, estimated: true });
  });
});

describe("the plan account cap", () => {
  const HOUR = 3600_000;
  it("seats: a free one under the cap, the same wallet's again, none past it; an unconfirmed one lapses, a confirmed one never", () => {
    let seats: PlanSeats = {};
    const MIN = 60_000;
    expect(PLAN_SEAT_HOLD_MS).toBe(HOUR); // the backstop for a first step sent with no known end
    let r = claimSeat(seats, "a", 2, 0, PLAN_SEAT_HOLD_MS);
    expect(r.ok).toBe(true);
    r = claimSeat(r.seats, "b", 2, 10 * MIN, PLAN_SEAT_HOLD_MS);
    expect(r.ok).toBe(true);
    seats = { ...r.seats, b: { at: 10 * MIN, confirmed: true } };
    expect(claimSeat(seats, "c", 2, 20 * MIN, PLAN_SEAT_HOLD_MS).ok).toBe(false);
    expect(claimSeat(seats, "a", 2, 20 * MIN, PLAN_SEAT_HOLD_MS).ok).toBe(true);
    // a's hold lapses after PLAN_SEAT_HOLD_MS with its first step never confirmed: c gets it; b (confirmed) stays for good.
    const later = PLAN_SEAT_HOLD_MS + 1;
    expect(Object.keys(liveSeats(seats, later, PLAN_SEAT_HOLD_MS))).toEqual(["b"]);
    expect(claimSeat(seats, "c", 2, later, PLAN_SEAT_HOLD_MS).ok).toBe(true);
    expect(claimSeat({ b: { at: 0, confirmed: true } }, "c", 1, 10 * PLAN_SEAT_HOLD_MS, PLAN_SEAT_HOLD_MS).ok).toBe(false);
  });

  it("the cap comes from PLAN_ACCOUNT_CAP when it is a whole number, else the default", () => {
    expect(planAccountCap(undefined, 25)).toBe(25);
    expect(planAccountCap("40", 25)).toBe(40);
    expect(planAccountCap(" 0 ", 25)).toBe(0);
    for (const bad of ["", "ten", "-1", "2.5", "1e3"]) expect(planAccountCap(bad, 25), bad).toBe(25);
  });

  /** A seat object that records what the desk asked, answering `room` and `claim` as given. */
  const recorder = (o: { room?: () => boolean; claim?: () => boolean } = {}) => {
    const calls: string[] = [];
    const seat: Seat = {
      room: async () => (calls.push("room"), o.room ? o.room() : true),
      claim: async () => (calls.push("claim"), o.claim ? o.claim() : true),
      confirm: async () => void calls.push("confirm"),
      release: async () => void calls.push("release"),
    };
    return { calls, seat };
  };
  /** The real seat rules (planOpen.ts), in memory and shared between desks, as the one plan-seats object keeps them. */
  const sharedSeats = (cap: number, now: () => number) => {
    let seats: PlanSeats = {};
    return {
      get: () => seats,
      for: (owner: string): Seat => ({
        room: async () => {
          const live = liveSeats(seats, now(), PLAN_SEAT_HOLD_MS);
          return !!live[owner] || Object.keys(live).length < cap;
        },
        claim: async () => {
          const r = claimSeat(seats, owner, cap, now(), PLAN_SEAT_HOLD_MS);
          seats = r.seats;
          return r.ok;
        },
        confirm: async () => void (seats = { ...seats, [owner]: { at: now(), confirmed: true } }),
        release: async () => {
          if (seats[owner] && !seats[owner].confirmed) seats = Object.fromEntries(Object.entries(seats).filter(([k]) => k !== owner));
        },
      }),
    };
  };
  const AMOUNTS = { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [BREAKOUT_MINT] };
  async function planDesk(seat: Seat, w?: FakeDeskWorld) {
    const world = w ?? (await FakeDeskWorld.create());
    const owner = await newKey();
    const store = new MapStore();
    const desk = new Desk(store, world, world.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true, planSeat: seat });
    await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    return { w: world, owner, store, desk };
  }

  it("full: a new setup is refused plainly before anything is built or any key is made, and nothing is taken", async () => {
    const { calls, seat } = recorder({ room: () => false });
    const { w, store, desk } = await planDesk(seat);
    const r = await desk.startSetup(AMOUNTS);
    expect(r).toEqual({ status: 403, body: { error: PLANS_FULL, full: true } });
    expect(store.get("planKey")).toBeNull();
    expect(w.calls.cg).toBe(0); // no token checks spent
    expect(calls).toEqual(["room"]);
    expect(desk.planState(true, null, true).full).toBe(true);
  });

  it("starting a setup takes nothing; the seat is taken just before the signed first step is sent, and kept for good once it lands", async () => {
    const { calls, seat } = recorder();
    const { w, owner, desk } = await planDesk(seat);
    const start = await desk.startSetup(AMOUNTS);
    expect(start.status).toBe(200);
    expect(calls).toEqual(["room"]); // asked, nothing taken
    let sentBeforeClaim = -1;
    w.beforeSend = () => void (sentBeforeClaim = calls.indexOf("claim"));
    const next = start.body.next as { index: number; transaction: string };
    const one = await desk.submitSetupStep(start.body.setupId, next.index, await signWire(next.transaction, owner));
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(sentBeforeClaim).toBe(1); // the claim came before the send
    expect(calls).toEqual(["room", "claim", "confirm"]);
  });

  it("two wallets, one place left: both may start; the first signed first step takes it; the second is refused before anything is sent", async () => {
    let clock = Date.now();
    const seats = sharedSeats(1, () => clock);
    const a = await planDesk(seats.for("a"));
    const b = await planDesk(seats.for("b"));
    const sa = await a.desk.startSetup(AMOUNTS);
    const sb = await b.desk.startSetup(AMOUNTS);
    expect([sa.status, sb.status]).toEqual([200, 200]); // starting takes nothing, so both can
    expect(seats.get()).toEqual({});
    const na = sa.body.next as { index: number; transaction: string };
    const nb = sb.body.next as { index: number; transaction: string };
    expect((await a.desk.submitSetupStep(sa.body.setupId, na.index, await signWire(na.transaction, a.owner))).status).toBe(200);
    const sentBefore = b.w.sent.length;
    const refused = await b.desk.submitSetupStep(sb.body.setupId, nb.index, await signWire(nb.transaction, b.owner));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: PLANS_FULL_NOT_SENT, notSent: true, full: true, failedStep: 1 });
    expect(b.w.sent.length).toBe(sentBefore); // nothing went to Solana
    expect(Object.keys(seats.get())).toEqual(["a"]);
    expect(seats.get().a.confirmed).toBe(true);
    // And a new start for b now hears "full" at once.
    expect((await b.desk.startSetup(AMOUNTS)).body).toEqual({ error: PLANS_FULL, full: true });
    clock += 2 * PLAN_SEAT_HOLD_MS; // a confirmed seat never lapses
    expect(Object.keys(liveSeats(seats.get(), clock, PLAN_SEAT_HOLD_MS))).toEqual(["a"]);
  });

  it("a first step refused before sending, or failed on Solana, gives its seat back; one sent with no known end keeps it until the desk finds it never landed", async () => {
    for (const how of ["refused", "fail"] as const) {
      const { calls, seat } = recorder();
      const { w, owner, desk } = await planDesk(seat);
      const start = await desk.startSetup(AMOUNTS);
      const next = start.body.next as { index: number; transaction: string };
      w.sendPlan.push(how);
      const r = await desk.submitSetupStep(start.body.setupId, next.index, await signWire(next.transaction, owner));
      expect(r.status, how).toBe(422);
      expect(calls, how).toEqual(["room", "claim", "release"]);
      // Signed again (rebuilt fresh): the seat is taken again just before that send.
      const again = r.body.next as { index: number; transaction: string };
      expect((await desk.submitSetupStep(r.body.setupId, again.index, await signWire(again.transaction, owner))).status, how).toBe(200);
      expect(calls, how).toEqual(["room", "claim", "release", "claim", "confirm"]);
    }
    const { calls, seat } = recorder();
    const { w, owner, desk } = await planDesk(seat);
    const start = await desk.startSetup(AMOUNTS);
    const next = start.body.next as { index: number; transaction: string };
    w.sendPlan.push("lost");
    const lost = await desk.submitSetupStep(start.body.setupId, next.index, await signWire(next.transaction, owner));
    expect(lost.status).toBe(202);
    expect(calls).toEqual(["room", "claim"]); // kept while its end is unknown
    await desk.tick();
    expect(calls).toEqual(["room", "claim"]);
    w.clock += 31 * 60_000; // never found: it didn't land
    await desk.tick();
    expect(calls).toEqual(["room", "claim", "release"]);
  });

  it("an owner with a step on chain is never affected: the cap is not asked again, and step 1 landing keeps the seat for good", async () => {
    let open = true;
    const { calls, seat } = recorder({ room: () => open, claim: () => open });
    const { w, owner, desk } = await planDesk(seat);
    const one = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), AMOUNTS, 1);
    expect(one.last.status).toBe(200);
    expect(calls).toEqual(["room", "claim", "confirm"]);
    open = false; // the cap fills meanwhile
    const resumed = await desk.startSetup({});
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    // Even new amounts after step 1 are a resume (the account is fixed): never refused as full.
    expect((await desk.startSetup({ ...AMOUNTS, depositUsd: 30 })).status).toBe(200);
    // The later steps take no seat either.
    const rest = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), AMOUNTS);
    expect(rest.last.status, JSON.stringify(rest.last.body)).toBe(200);
    expect(calls.filter((c) => c === "claim")).toHaveLength(1);
    expect(calls.filter((c) => c === "room")).toHaveLength(1);
  });

  it("a setup refused by the token checks took nothing, so there is nothing to give back", async () => {
    const { calls, seat } = recorder();
    const w = await FakeDeskWorld.create();
    w.market = null; // no market facts: the token rules refuse
    const { desk } = await planDesk(seat, w);
    const r = await desk.startSetup(AMOUNTS);
    expect(r.status).toBe(400);
    expect(calls).toEqual(["room"]);
  });

  it("one token check serves every wallet for the day: a token checked today is free, even when the day's 300 are used up", async () => {
    const kept = new Map<string, Awaited<ReturnType<NonNullable<FakeDeskWorld["checkedToday"]>>>>();
    const share = (w: FakeDeskWorld) => {
      w.checkedToday = async (m) => kept.get(m) ?? null;
      w.rememberCheck = async (m, v) => void kept.set(m, v);
      return w;
    };
    const first = await planDesk(recorder().seat, share(await FakeDeskWorld.create()));
    first.w.checksLeft = 1;
    const p1 = await first.desk.previewTokens([BREAKOUT_MINT]);
    expect(p1.status).toBe(200);
    expect(first.w.checksLeft).toBe(0); // a fresh check takes one
    expect(kept.get(BREAKOUT_MINT)).toMatchObject({ ok: true });
    // Another wallet, after everyone's checks for the day are used up: the same token is free and asks nobody.
    const second = await planDesk(recorder().seat, share(await FakeDeskWorld.create()));
    second.w.checksLeft = 0;
    const cg = second.w.calls.cg;
    const p2 = await second.desk.previewTokens([BREAKOUT_MINT]);
    expect(p2.status).toBe(200);
    expect(p2.body).toEqual(p1.body);
    expect(second.w.calls.cg).toBe(cg);
    expect((await second.desk.startSetup(AMOUNTS)).status).toBe(200); // a setup naming it isn't held back either
    // A token nobody checked today still needs a fresh check, and the day's are used up.
    expect((await second.desk.previewTokens([OTHER_MINT])).status).toBe(429);
  });

  it("only a complete check is kept: a failed read is never kept; a pass is kept for the day; a refusal for ten minutes", async () => {
    const kept = new Map<string, { v: NonNullable<Awaited<ReturnType<NonNullable<FakeDeskWorld["checkedToday"]>>>>; until: number }>();
    const share = (w: FakeDeskWorld) => {
      w.checkedToday = async (m) => {
        const k = kept.get(m);
        return k && k.until > w.clock ? k.v : null;
      };
      w.rememberCheck = async (m, v, keep) => void kept.set(m, { v, until: keep === "day" ? Number.POSITIVE_INFINITY : w.clock + keep * 1000 });
      return w;
    };
    const { w, desk } = await planDesk(recorder().seat, share(await FakeDeskWorld.create()));
    // A read that failed (CoinGecko's facts didn't come back): refused for now, and not kept for anyone.
    w.market = null;
    const failed = await desk.previewTokens([BREAKOUT_MINT]);
    expect((failed.body.tokens as { ok: boolean }[])[0].ok).toBe(false);
    expect(kept.has(BREAKOUT_MINT)).toBe(false);
    // Nor when Solana's read of the mint failed (it comes back as no account).
    w.market = GOOD_MARKET;
    w.mint = null;
    expect(((await desk.previewTokens([BREAKOUT_MINT])).body.tokens as { ok: boolean }[])[0].ok).toBe(false);
    expect(kept.has(BREAKOUT_MINT)).toBe(false);
    w.mint = mintData();
    // The reads work again: a fresh check, and the pass is kept for the day.
    const cg = w.calls.cg;
    const passed = await desk.previewTokens([BREAKOUT_MINT]);
    expect((passed.body.tokens as { ok: boolean }[])[0].ok).toBe(true);
    expect(w.calls.cg).toBeGreaterThan(cg);
    expect(kept.get(BREAKOUT_MINT)?.until).toBe(Number.POSITIVE_INFINITY);
    // A refusal made from complete facts (a thin market) is kept ten minutes, then checked again.
    w.market = { ...GOOD_MARKET, liquidityUsd: 1_000 };
    const thin = await desk.previewTokens([OTHER_MINT]);
    expect((thin.body.tokens as { ok: boolean; why: string }[])[0]).toMatchObject({ ok: false, why: expect.stringMatching(/^thin:/) });
    expect(kept.get(OTHER_MINT)?.until).toBe(w.clock + TOKEN_REFUSAL_KEEP_S * 1000);
    expect(TOKEN_REFUSAL_KEEP_S).toBe(600);
    w.market = GOOD_MARKET; // its pool filled up
    const before = w.calls.cg;
    expect(((await desk.previewTokens([OTHER_MINT])).body.tokens as { ok: boolean }[])[0].ok).toBe(false); // still the kept refusal
    expect(w.calls.cg).toBe(before);
    w.clock += TOKEN_REFUSAL_KEEP_S * 1000 + 1;
    expect(((await desk.previewTokens([OTHER_MINT])).body.tokens as { ok: boolean }[])[0].ok).toBe(true); // checked afresh
    expect(w.calls.cg).toBeGreaterThan(before);
  });

  it("existing plans keep every control when the cap is full: sells, withdrawals, stop, revoke and deposits within the limit", async () => {
    const seat: Seat = { room: async () => false, claim: async () => false, confirm: async () => {}, release: async () => {} };
    // The seat refuses everyone new, but this plan was set up already (room and claim are only asked of a new setup).
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const store = new MapStore();
    const plain = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
    await plain.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    expect((await setUpOneByOne(plain, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [BREAKOUT_MINT] })).last.status).toBe(200);
    w.setBal(owner.address, USDC_MINT, usdc(100));
    const keys = planKeyRing(store, testWrapSecret(), owner.address);
    void keys;
    const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, "unused", owner.address), planOpen: () => true, planSeat: seat });
    for (const body of [deposit(5), { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" }, { kind: "stop" }, { kind: "revoke" }]) expect((await desk.prepareOwnerAction(body)).status, JSON.stringify(body)).toBe(200);
    expect(desk.planState(true, null, false).full).toBe(false);
  });
});
