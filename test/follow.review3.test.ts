// The lead's review of the review-2 fixes: the owner action "flag" (a closed stop flag put back, both kinds) and the
// plain words while it's missing; chain reads on a cadence (Breakout idle with only USDC, plans counting only the tokens
// they can act on); token checks gated and shared per wallet on every path; the vault chart from the desk's own amounts;
// a revoke whose end wasn't known; a removed owner still taking exits; gas_back's refusals said as "not sent".
import { describe, expect, it } from "vitest";
import { getBase58Decoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowRule } from "../src/core/follow/contract";
import { CHAIN_WATCH_MS, Desk, DESK_PASS_MS, FLAG_HALTED, IDLE_PASS_MS, PLAN_CHECKS_PER_WALLET_DAY, PLAN_CHECKS_WALLET_FULL, REVOKED_PASS_MS, type DeskStore } from "../src/core/follow/desk";
import { fakeAddress } from "../src/core/follow/fakeChain";
import { planKeyRing } from "../src/core/follow/planKey";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, OTHER_MINT, pushEvent, setUpOneByOne, siteBody, siteCard, testWrapSecret } from "./e2e/support/follow";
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
type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey; open: { v: boolean }; following: { v: boolean } };
async function plan(o: { w?: FakeDeskWorld; open?: boolean } = {}): Promise<Rig> {
  const w = o.w ?? (await FakeDeskWorld.create());
  w.prices_[OTHER_MINT] = 2;
  const owner = await newKey();
  const store = new MapStore();
  const open = { v: o.open ?? true };
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => open.v });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const out = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [BREAKOUT_MINT] });
  expect(out.last.status).toBe(200);
  await desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false });
  await desk.tick();
  return { w, desk, store, owner, open, following: { v: true } };
}
async function breakout(): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const following = { v: true };
  const desk = new Desk(store, w, w.chain(), owner.address, { following: () => following.v });
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  const out = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t));
  expect(out.last.status).toBe(200);
  await desk.tick();
  return { w, desk, store, owner, open: { v: true }, following };
}
async function ownerAction(r: Rig, body: Parameters<Desk["prepareOwnerAction"]>[0]) {
  const a = await r.desk.prepareOwnerAction(body);
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  const done = await r.desk.submitOwnerAction(a.body.actionId, await signWire(a.body.transaction as string, r.owner));
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done;
}
const swaps = (w: FakeDeskWorld) => w.sent.map((x) => x.effect).filter((e) => e?.kind === "swap");
const closeFlag = async (r: Rig) => r.w.flags.add(await fakeAddress(`${r.desk.state().account!.stopFlag}:closed`));

describe("1: the stop flag's account closed, and put back", () => {
  it("Breakout: sales and stop-losses are halted, said plainly; 'flag' puts it back and the waiting sale goes", async () => {
    const r = await breakout();
    await r.desk.onEvents([pushEvent("opened", 900)]);
    await r.desk.tick();
    await closeFlag(r);
    await r.desk.onEvents([pushEvent("closed", 900)]);
    await r.desk.tick();
    let s = r.desk.state();
    expect(s).toMatchObject({ status: "problem", problem: FLAG_HALTED });
    expect(swaps(r.w).filter((e) => e!.side === "sell")).toHaveLength(0);
    // stop and resume refuse while it is missing (as the real chain does); "flag" is the fix, owner-signed and checked.
    await expect(r.desk.prepareOwnerAction({ kind: "stop" })).rejects.toThrow(/stop flag's account was closed/);
    const done = await ownerAction(r, { kind: "flag" });
    expect(done.body.ok).toBe(true);
    await r.desk.tick();
    s = r.desk.state();
    expect(s.status).toBe("watching");
    expect(swaps(r.w).filter((e) => e!.side === "sell")).toHaveLength(1);
    expect(s.positions.find((p) => p.tradeSeq === 900)!.status).toBe("closed");
    // Put back when it isn't missing: the chain says there's nothing to put back.
    await expect(r.desk.prepareOwnerAction({ kind: "flag" })).rejects.toThrow(/nothing to put back/);
  });

  it("a plan too; a flag put back must be exactly what was built and signed by the owner", async () => {
    const r = await plan();
    await closeFlag(r);
    r.w.clock += IDLE_PASS_MS; // a plan with nothing to watch looks at the chain every 30 minutes
    await r.desk.tick();
    expect(r.desk.planState(true)).toMatchObject({ status: "problem", problem: FLAG_HALTED });
    const a = await r.desk.prepareOwnerAction({ kind: "flag" });
    // Not signed by the owner: refused, nothing sent (the same check as every owner action).
    const unsigned = await r.desk.submitOwnerAction(a.body.actionId, a.body.transaction);
    expect(unsigned).toMatchObject({ status: 403, body: { error: "the transaction is not signed", notSent: true } });
    const b = await r.desk.prepareOwnerAction({ kind: "flag" });
    expect((await r.desk.submitOwnerAction(b.body.actionId, await signWire(b.body.transaction as string, r.owner))).status).toBe(200);
    await r.desk.tick();
    expect(r.desk.planState(true).status).toBe("running");
  });
});

describe("2 and 4: chain reads on a cadence", () => {
  it("Breakout holding only USDC: passes every minute (the site is free), the chain every 30 minutes; a new trade reads it at once", async () => {
    const r = await breakout();
    const reads0 = r.w.chainReads;
    for (let i = 0; i < 10; i++) {
      r.w.clock += 60_000;
      expect((await r.desk.tick()).next).toBe(r.w.clock + DESK_PASS_MS);
    }
    expect(r.w.chainReads).toBe(reads0); // ten minutes, no chain read
    r.w.clock += IDLE_PASS_MS;
    await r.desk.tick();
    expect(r.w.chainReads).toBe(reads0 + 1);
    // A pushed trade: read and bought in the same pass.
    await r.desk.onEvents([pushEvent("opened", 901, { at: new Date(r.w.clock).toISOString() })]);
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1);
    // While it is open: the chain every 5 minutes, not every minute.
    const reads1 = r.w.chainReads;
    for (let i = 0; i < 4; i++) {
      r.w.clock += 60_000;
      await r.desk.tick();
    }
    expect(r.w.chainReads).toBe(reads1);
    r.w.clock += CHAIN_WATCH_MS;
    await r.desk.tick();
    expect(r.w.chainReads).toBe(reads1 + 1);
  });

  it("Breakout idle: a new trade seen on the site reads the account first (a quietly raised stop flag means no buy)", async () => {
    const r = await breakout();
    r.w.clock += 60_000;
    await r.desk.tick();
    r.w.flags.add(r.desk.state().account!.stopFlag);
    r.w.site = siteBody([siteCard(920, { openedAt: new Date(r.w.clock).toISOString() })]);
    r.w.clock += 60_000;
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(0);
    expect(r.desk.state().journal.find((e) => e.ticketId.startsWith("tk:920:opened"))).toMatchObject({ state: "skipped", why: "the stop flag is raised: no buys" });
  });

  it("a plan: a dust token sent to the vault doesn't keep it on 1-minute passes; a listed token it holds does", async () => {
    const r = await plan();
    const dust = getBase58Decoder().decode(new Uint8Array(32).fill(91));
    r.w.setBal(r.desk.state().account!.vault, dust, 1n);
    r.w.clock += IDLE_PASS_MS;
    expect((await r.desk.tick()).next).toBe(r.w.clock + IDLE_PASS_MS);
    r.w.setBal(r.desk.state().account!.vault, BREAKOUT_MINT, 5_000_000n);
    r.w.clock += IDLE_PASS_MS;
    expect((await r.desk.tick()).next).toBe(r.w.clock + DESK_PASS_MS);
  });
});

describe("3: token checks on every path: PLAN_OPEN, the acceptance, a per-wallet daily share", () => {
  it("the tokens action needs plans open and the warning accepted", async () => {
    const r = await plan();
    r.open.v = false;
    expect((await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT] })).status).toBe(403);
    r.open.v = true;
    const data = JSON.parse(r.store.get("desk")!);
    data.accepted = null;
    r.store.put("desk", JSON.stringify(data));
    expect((await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT] })).status).toBe(409);
  });

  it(`one wallet uses at most ${PLAN_CHECKS_PER_WALLET_DAY} checks a day, across previews and token changes; others aren't blocked`, async () => {
    const w = await FakeDeskWorld.create();
    const a = await plan({ w }); // its setup used 1
    const seven = Array.from({ length: 7 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(60 + i)));
    for (let i = 0; i < 4; i++) expect((await a.desk.previewTokens(seven)).status).toBe(200); // 1 + 28 = 29
    const over = await a.desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT] });
    expect(over).toEqual({ status: 429, body: { error: PLAN_CHECKS_WALLET_FULL } });
    expect((await a.desk.previewTokens([OTHER_MINT])).status).toBe(200); // the 30th
    expect((await a.desk.previewTokens([OTHER_MINT])).body).toEqual({ error: PLAN_CHECKS_WALLET_FULL });
    const b = await plan({ w });
    expect((await b.desk.previewTokens(seven)).status).toBe(200);
    // A new day: a fresh share.
    a.w.clock += 86_400_000;
    expect((await a.desk.previewTokens([OTHER_MINT])).status).toBe(200);
  });
});

describe("5: the vault chart", () => {
  it("from the desk's own amounts: crumbs and outside tokens left out, and an unpriced position doesn't stop the points", async () => {
    const r = await plan();
    const p = await r.desk.previewRule({ rule: { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 10 }, once: true } });
    await r.desk.saveRule(p.body.previewId);
    await r.desk.tick();
    await r.desk.tick(); // 20 BRK for $10: the vault is $90 USDC + $10 BRK
    const vault = r.desk.state().account!.vault;
    r.w.setBal(vault, BREAKOUT_MINT, 30_000_000n); // 10 more BRK from outside
    r.w.setBal(vault, getBase58Decoder().decode(new Uint8Array(32).fill(92)), 9_000_000n); // a stranger token
    r.w.clock += CHAIN_WATCH_MS;
    await r.desk.tick();
    expect(r.desk.state().vaultValue.at(-1)!.usd).toBe(100);
    r.w.prices_[BREAKOUT_MINT] = 0.6; // the desk's 20 BRK: $12
    r.w.clock += 60_000;
    await r.desk.tick();
    expect(r.desk.state().vaultValue.at(-1)!.usd).toBe(102);
    // No price this minute: still a point, at the last price.
    delete r.w.prices_[BREAKOUT_MINT];
    const n = r.desk.state().vaultValue.length;
    r.w.clock += 60_000;
    await r.desk.tick();
    expect(r.desk.state().vaultValue).toHaveLength(n + 1);
    expect(r.desk.state().vaultValue.at(-1)!.usd).toBe(102);
  });
});

describe("6 and 10: a revoke whose end wasn't known", () => {
  it("is looked up on the next pass; once confirmed the passes slow down, balances still refresh, and state says revoked", async () => {
    const r = await breakout();
    const a = await r.desk.prepareOwnerAction({ kind: "revoke" });
    r.w.sendPlan = ["lost"];
    expect((await r.desk.submitOwnerAction(a.body.actionId, await signWire(a.body.transaction as string, r.owner))).status).toBe(202);
    expect(r.desk.state().revokedAt).toBeNull();
    const last = r.w.sent.at(-1)!;
    r.w.landed.set(last.signature, true);
    r.w.apply(last.effect);
    await r.desk.tick();
    const s = r.desk.state();
    expect(s.revokedAt).toBeTruthy();
    expect(s.status).toBe("problem");
    // Revoked: a slow balance refresh only; tokens that arrive later show, and can be withdrawn.
    r.w.clock += 60_000;
    expect((await r.desk.tick()).next).toBe(r.w.clock + REVOKED_PASS_MS);
    r.w.setBal(s.account!.vault, OTHER_MINT, 1_000_000n);
    r.w.clock += REVOKED_PASS_MS;
    await r.desk.tick();
    expect(r.desk.state().vaultBalances!.some((b) => b.mint === OTHER_MINT)).toBe(true);
    expect((await r.desk.prepareOwnerAction({ kind: "withdraw", mint: OTHER_MINT, amountRaw: "1000000" })).status).toBe(200);
  });
});

describe("7: a removed owner still takes the exits of trades it holds", () => {
  it("an exit push sells it; a push about a trade it doesn't hold is dropped", async () => {
    const r = await breakout();
    await r.desk.onEvents([pushEvent("opened", 910)]);
    await r.desk.tick();
    r.following.v = false;
    expect(await r.desk.onEvents([pushEvent("closed", 911), pushEvent("closed", 910)])).toEqual({ accepted: 1 });
    await r.desk.tick();
    expect(r.desk.state().positions.find((p) => p.tradeSeq === 910)!.status).toBe("closed");
  });
});

describe("10: gas_back refusals are 'not sent'", () => {
  it("no blockhash: a 4xx saying nothing was sent", async () => {
    const r = await plan();
    r.w.latestBlockhash = async () => {
      throw new Error("rpc down");
    };
    const out = await r.desk.prepareOwnerAction({ kind: "gas_back" });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ notSent: true, error: expect.stringMatching(/nothing was sent/) });
    void USDC_MINT;
    void ({} as FollowRule);
  });
});
