// Setup one step at a time, in Node: the desk with the stand-in chain and a fake world that behaves like Solana and like
// Phantom (a transaction is simulated against the chain as it is now, before it is signed and before it is sent).
// The old way (sign all four, then send) fails there exactly as the owner's first real setup did; the new way passes,
// resumes after any step, rebuilds step 1 when Squads' index moved, and refuses whatever wasn't built for that step.
import { describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, SETUP_STEPS } from "../src/core/follow/contract";
import { Desk, type DeskStore } from "../src/core/follow/desk";
import { fakeEffect } from "../src/core/follow/fakeChain";
import { USDC_MINT } from "../src/core/jupiter";
import { FakeDeskWorld, setUpOneByOne, WalletRefused } from "./e2e/support/follow";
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

const AMOUNTS = { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 };

async function rig() {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const chain = w.chain();
  const desk = new Desk(store, w, chain, owner.address);
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  const sign = (t: string) => signWire(t, owner);
  /** A Phantom-like wallet: simulates against the chain now, refuses what fails, else signs. */
  const wallet = async (t: string) => {
    const why = w.simulateNow(t);
    if (why) throw new WalletRefused(why);
    return sign(t);
  };
  return { w, owner, store, chain, desk, sign, wallet, again: () => new Desk(store, w, chain, owner.address) };
}
const setupSends = (w: FakeDeskWorld) => w.sent.map((x) => fakeEffect(x.wire)).filter((e) => e?.kind === "setup");

describe("setup, one step at a time", () => {
  it("the old way (sign all four, then send) fails in a wallet that simulates as it signs: step 2 needs step 1's account", async () => {
    const { w, chain, owner, wallet } = await rig();
    const { transactions } = await chain.setup({ owner: owner.address, chiefKey: w.chiefKey, depositUsdcRaw: 20_000_000n, ...AMOUNTS });
    expect(transactions).toHaveLength(SETUP_STEPS);
    await wallet(transactions[0]);
    const refused = await wallet(transactions[1]).then(
      () => null,
      (e: Error) => e,
    );
    expect(refused).toBeInstanceOf(WalletRefused);
    expect(refused!.message).toMatch(/AccountNotInitialized/);
    // Step 3 too; step 4 (the lookup table) would sign, as on mainnet.
    expect(w.simulateNow(transactions[2])).toMatch(/AccountNotInitialized/);
    expect(w.simulateNow(transactions[3])).toBeNull();
    expect(w.sent).toEqual([]);
  });

  it("the new way: each step simulated, signed, sent and confirmed before the next is built; the account is the desk's after step 4", async () => {
    const { w, desk, owner, sign } = await rig();
    const seen: number[] = [];
    const { last, answers } = await setUpOneByOne(desk, owner, sign, (t) => {
      seen.push(Number(fakeEffect(t)!.step));
      return w.simulateNow(t);
    }, AMOUNTS);
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
    expect(answers.map((a) => (a.body.done as number[]).length)).toEqual([0, 1, 2, 3, 4]);
    expect(last.body).toMatchObject({ ok: true, next: null, done: [1, 2, 3, 4] });
    expect(setupSends(w).map((e) => e!.step)).toEqual(["1", "2", "3", "4"]);
    const s = desk.state();
    expect(s.status).toBe("watching");
    expect(s.setup).toBeNull();
    expect(s.account!.createdSignatures).toHaveLength(SETUP_STEPS);
    expect(s.account!.lookupTable).toBe(answers[4].body.account && (answers[4].body.account as { lookupTable: string }).lookupTable);
    expect(w.bal(s.account!.vault, USDC_MINT)).toBe(20_000_000n);
    expect((await w.chain().read(s.account!)).ok).toBe(true);
  });

  it("a new visit after step 2 carries on from step 3, read from the chain; the account and amounts stay as they were", async () => {
    const { w, owner, sign, again } = await rig();
    const first = again();
    const { last } = await setUpOneByOne(first, owner, sign, (t) => w.simulateNow(t), AMOUNTS, 2);
    expect(last.body.done).toEqual([1, 2]);
    const settings = (last.body.account as { settings: string }).settings;
    // A new visit (a restart of the desk): the page shows where it stands, then resumes with no amounts.
    const desk = again();
    expect(desk.state().setup).toMatchObject({ done: [1, 2], steps: SETUP_STEPS, amounts: AMOUNTS });
    const resumed = await desk.startSetup({});
    expect(resumed.body).toMatchObject({ done: [1, 2], next: { index: 3 } });
    // New amounts after step 1 change nothing: the account is fixed.
    const changed = await desk.startSetup({ depositUsd: 99, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
    expect(changed.body).toMatchObject({ amounts: AMOUNTS, next: { index: 3 } });
    expect((changed.body.account as { settings: string }).settings).toBe(settings);
    const step3 = changed.body.next as { index: number; transaction: string };
    let r = await desk.submitSetupStep(changed.body.setupId, 3, await sign(step3.transaction));
    expect(r.body).toMatchObject({ ok: true, done: [1, 2, 3], next: { index: 4 } });
    r = await desk.submitSetupStep(r.body.setupId, 4, await sign((r.body.next as { transaction: string }).transaction));
    expect(r.body).toMatchObject({ ok: true, done: [1, 2, 3, 4], next: null });
    expect(desk.state().account!.settings).toBe(settings);
    expect(setupSends(w).map((e) => e!.step)).toEqual(["1", "2", "3", "4"]);
  });

  it("a step that landed some other way is skipped: progress comes from the chain", async () => {
    const { w, owner, sign, again, chain } = await rig();
    const desk = again();
    const { last } = await setUpOneByOne(desk, owner, sign, (t) => w.simulateNow(t), AMOUNTS, 1);
    // Step 3 lands out of band (signed and sent from elsewhere).
    const a = last.body.account as Parameters<typeof chain.setupStep>[0]["account"];
    const step3 = await chain.setupStep({ owner: owner.address, chiefKey: w.chiefKey, depositUsdcRaw: 20_000_000n, ...AMOUNTS, step: 3, account: a });
    w.apply(fakeEffect(step3.transaction));
    const r = await desk.startSetup({});
    expect(r.body).toMatchObject({ done: [1, 3], next: { index: 2 } });
    const after2 = await desk.submitSetupStep(r.body.setupId, 2, await sign((r.body.next as { transaction: string }).transaction));
    expect(after2.body).toMatchObject({ ok: true, done: [1, 2, 3], next: { index: 4 } });
  });

  it("Squads' index moved before signing: the wallet refuses step 1; trying again builds step 1 at the new index", async () => {
    const { w, owner, sign, desk } = await rig();
    const start = await desk.startSetup(AMOUNTS);
    const oldSettings = (start.body.account as { settings: string }).settings;
    w.squads += 1n; // someone else created a smart account meanwhile
    expect(w.simulateNow((start.body.next as { transaction: string }).transaction)).toMatch(/index moved/);
    const again = await desk.startSetup({});
    const newSettings = (again.body.account as { settings: string }).settings;
    expect(newSettings).not.toBe(oldSettings);
    expect(again.body.next).toMatchObject({ index: 1 });
    const { last } = await setUpOneByOne({ startSetup: async () => again, submitSetupStep: (a, b, c) => desk.submitSetupStep(a, b, c) }, owner, sign, (t) => w.simulateNow(t));
    expect(last.body).toMatchObject({ ok: true, done: [1, 2, 3, 4] });
    expect(desk.state().account!.settings).toBe(newSettings);
  });

  it("Squads' index moved between signing and sending: Solana refuses step 1, and the answer carries step 1 built again at the new index", async () => {
    const { w, sign, desk } = await rig();
    const start = await desk.startSetup(AMOUNTS);
    const signed = await sign((start.body.next as { transaction: string }).transaction);
    w.squads += 1n;
    const r = await desk.submitSetupStep(start.body.setupId, 1, signed);
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ ok: false, failedStep: 1, notSent: true, done: [], next: { index: 1 } });
    expect(r.body.error).toMatch(/^Solana refused step 1 before sending \(.*index moved/);
    expect((r.body.account as { settings: string }).settings).not.toBe((start.body.account as { settings: string }).settings);
    const ok = await desk.submitSetupStep(r.body.setupId, 1, await sign((r.body.next as { transaction: string }).transaction));
    expect(ok.body).toMatchObject({ ok: true, done: [1], next: { index: 2 } });
  });

  it("once step 1 is on chain the account is fixed: the chain refuses to build step 1 again", async () => {
    const { w, owner, sign, desk, chain } = await rig();
    const { last } = await setUpOneByOne(desk, owner, sign, (t) => w.simulateNow(t), AMOUNTS, 1);
    w.squads += 5n;
    await expect(chain.setupStep({ owner: owner.address, chiefKey: w.chiefKey, depositUsdcRaw: 1n, ...AMOUNTS, step: 1, account: last.body.account as never })).rejects.toThrow(/already on chain/);
    const r = await desk.startSetup({});
    expect((r.body.account as { settings: string }).settings).toBe((last.body.account as { settings: string }).settings);
  });

  it("a step whose answer was lost: it may have landed, so the next pass reads the chain; the last step's lost answer still ends the setup", async () => {
    const { w, owner, sign, desk } = await rig();
    w.sendPlan = ["ok", "lost"];
    const r1 = await setUpOneByOne(desk, owner, sign, (t) => w.simulateNow(t), AMOUNTS, 2);
    expect(r1.last.status).toBe(202);
    expect(r1.last.body).toMatchObject({ unknown: true, failedStep: 2, next: null });
    expect(desk.wantsPasses()).toBe(true);
    // It did land.
    const lost = w.sent.at(-1)!;
    w.landed.set(lost.signature, true);
    w.apply(lost.effect);
    const r = await desk.startSetup({});
    expect(r.body).toMatchObject({ done: [1, 2], next: { index: 3 } });
    let s = await desk.submitSetupStep(r.body.setupId, 3, await sign((r.body.next as { transaction: string }).transaction));
    w.sendPlan = ["lost"];
    s = await desk.submitSetupStep(s.body.setupId, 4, await sign((s.body.next as { transaction: string }).transaction));
    expect(s.status).toBe(202);
    const four = w.sent.at(-1)!;
    w.landed.set(four.signature, true);
    w.apply(four.effect);
    await desk.tick();
    expect(desk.state()).toMatchObject({ status: "watching", setup: null });
  });

  it("refuses what wasn't built for this step: another step's transaction, an unsigned one, another wallet's, a reused step; and needs acceptance and sound amounts", async () => {
    const { w, owner, sign, store, chain } = await rig();
    const fresh = new Desk(new MapStore(), w, chain, owner.address);
    expect((await fresh.startSetup(AMOUNTS)).status).toBe(409); // not accepted yet
    const desk = new Desk(store, w, chain, owner.address);
    expect((await desk.startSetup({ depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 50 })).status).toBe(400);
    expect((await desk.startSetup({})).status).toBe(400); // nothing to resume, no amounts
    const start = await desk.startSetup(AMOUNTS);
    const tx1 = (start.body.next as { transaction: string }).transaction;
    const other: TestKey = await newKey();
    const theirs = (await chain.setup({ owner: other.address, chiefKey: w.chiefKey, depositUsdcRaw: 1n, ...AMOUNTS })).transactions[0];
    expect((await desk.submitSetupStep(start.body.setupId, 1, await signWire(theirs, other))).body.error).toBe("the transaction is not paid by your wallet");
    expect((await desk.submitSetupStep(start.body.setupId, 1, tx1)).body.error).toBe("the transaction is not signed");
    const s1 = await desk.submitSetupStep(start.body.setupId, 1, await sign(tx1));
    expect(s1.body).toMatchObject({ ok: true, next: { index: 2 } });
    // Step 1's transaction again in place of step 2's; and step 1 again.
    expect((await desk.submitSetupStep(start.body.setupId, 2, await sign(tx1))).body.error).toMatch(/your wallet changed the transaction/);
    expect((await desk.submitSetupStep(start.body.setupId, 1, await sign(tx1))).status).toBe(409);
    expect((await desk.submitSetupStep("someone-else", 2, await sign(tx1))).status).toBe(409);
    expect(setupSends(w)).toHaveLength(1);
    void owner;
  });
});
