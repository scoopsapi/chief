// The second review's desk fixes (contract.ts "review 2"): a holding's cost and value from the desk's own amounts (an
// outside top-up can't switch off a stop-loss), prices asked only for what the desk acts on, passes every minute only
// while there's something to watch and never after a revoke, chain RPC counted, a removed Breakout owner's desk making
// no new copies, a plan's gas sent back to its owner, each price reading counted once, and Token-2022 tokens whose
// shown amount drifts refused for plans.
import { describe, expect, it } from "vitest";
import { getBase58Decoder, type RpcTransport } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, type FollowRule } from "../src/core/follow/contract";
import { Desk, DESK_PASS_MS, DESK_PRICE_TOKENS, GAS_BACK_FEE_LAMPORTS, gasBackOnly, IDLE_PASS_MS, REVOKED_PASS_MS, REVOKED_WORDS, type DeskStore } from "../src/core/follow/desk";
import { address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Blockhash } from "@solana/kit";
import { transferSolIx } from "../src/core/squads/instructions";
import { planKeyRing } from "../src/core/follow/planKey";
import { judgeToken, mintFacts, TOKEN_PROGRAM } from "../src/core/follow/rules";
import { timedTransport } from "../src/core/follow/timedRpc";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, GOOD_MARKET, mintData, OTHER_MINT, pushEvent, setUpOneByOne, siteBody, siteCard, systemTransfers, testWrapSecret } from "./e2e/support/follow";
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
async function plan(o: { rules?: boolean } = {}): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const out = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [BREAKOUT_MINT] });
  expect(out.last.status).toBe(200);
  await desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false });
  await desk.tick();
  void o;
  return { w, desk, store, owner, following: { v: true } };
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
  return { w, desk, store, owner, following };
}
async function addRule(r: Rig, shape: unknown) {
  const p = await r.desk.previewRule({ rule: shape });
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  const s = await r.desk.saveRule(p.body.previewId);
  expect(s.status).toBe(200);
  return (s.body.rule as FollowRule).id;
}
const TOKEN = { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" };
/** A $10 BRK holding the plan bought itself (20 tokens at $0.50). */
async function own(r: Rig) {
  const id = await addRule(r, { scope: TOKEN, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 10 }, once: true });
  await r.desk.tick();
  await r.desk.tick();
  await r.desk.changeRule(id, "delete");
  const pos = r.desk.state().positions.find((p) => p.status === "open")!;
  expect(pos).toMatchObject({ heldRaw: "20000000", costUsd: 10 });
  return pos;
}
const swaps = (w: FakeDeskWorld) => w.sent.map((x) => x.effect).filter((e) => e?.kind === "swap");
const vaultOf = (r: Rig) => r.desk.state().account!.vault;

describe("M2: cost and value from the desk's own amounts", () => {
  it("the reviewer's airdrop: a 1% outside top-up doesn't stop a 20% stop-loss; only the desk's own amount is sold", async () => {
    const r = await plan();
    await own(r);
    r.w.setBal(vaultOf(r), BREAKOUT_MINT, 20_200_000n); // someone sends 1% more
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.prices_[BREAKOUT_MINT] = 0.38; // down 24%
    await r.desk.tick();
    await r.desk.tick();
    const s = r.desk.state();
    expect(s.journal.find((e) => e.ruleId === id && e.side === "sell"), JSON.stringify(s.journal.slice(0, 4))).toMatchObject({ state: "landed" });
    expect(s.journal.some((e) => /cost of .* isn't known/.test(e.why ?? ""))).toBe(false);
    expect(swaps(r.w).filter((e) => e!.side === "sell").map((e) => e!.in_amount)).toEqual(["20000000"]); // the desk's 20, not the 20.2
    expect(r.w.bal(vaultOf(r), BREAKOUT_MINT)).toBe(200_000n); // the outside top-up stays where it is
  });

  it("a large outside top-up (+50%) doesn't hide a 20% drawdown either: only the desk's own amount is valued", async () => {
    const r = await plan();
    await own(r);
    r.w.setBal(vaultOf(r), BREAKOUT_MINT, 30_000_000n); // 10 more tokens from outside
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.prices_[BREAKOUT_MINT] = 0.38; // the desk's 20 tokens: $7.60 for $10 paid (down 24%)
    await r.desk.tick();
    await r.desk.tick();
    expect(r.desk.state().journal.find((e) => e.ruleId === id && e.side === "sell")).toMatchObject({ state: "landed" });
    expect(r.w.bal(vaultOf(r), BREAKOUT_MINT)).toBe(10_000_000n);
  });

  it("a never-bought token with no price is left out of the account's value, so a share rule still works", async () => {
    const r = await plan();
    await own(r); // $10 of BRK in a $100 account
    const stranger = getBase58Decoder().decode(new Uint8Array(32).fill(77));
    r.w.setBal(vaultOf(r), stranger, 5_000_000n); // no price for it anywhere
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "max_share", pct: 8 }, action: { kind: "trim_to", pct: 5 }, once: false });
    await r.desk.tick();
    await r.desk.tick();
    expect(r.desk.state().journal.find((e) => e.ruleId === id && e.side === "sell")).toMatchObject({ state: "landed", action: "SELL_PART" });
  });
});

describe("M3: prices asked only for what the desk acts on", () => {
  it("active rules' tokens first, then open positions; never a vault balance the desk doesn't act on", async () => {
    const r = await plan();
    await own(r);
    const stranger = getBase58Decoder().decode(new Uint8Array(32).fill(78));
    r.w.setBal(vaultOf(r), stranger, 5_000_000n);
    await addRule(r, { scope: { kind: "token", mint: OTHER_MINT, symbol: "OTH" }, trigger: { kind: "price_above", usd: 99 }, action: { kind: "sell", sharePct: 10 }, once: false });
    r.w.pricesAsked = [];
    await r.desk.tick();
    expect(r.w.pricesAsked.at(-1)).toEqual([OTHER_MINT, BREAKOUT_MINT]);
  });

  it(`at most ${DESK_PRICE_TOKENS} tokens, rules' first, with one note a day when there are more`, async () => {
    const r = await plan();
    const data = JSON.parse(r.store.get("desk")!);
    const mints = Array.from({ length: 25 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(100 + i)));
    data.positions = mints.map((mint, i) => ({ tradeSeq: -(i + 1), mint, symbol: null, decimals: 6, boughtRaw: "1000000", heldRaw: "1000000", costUsd: 1, realizedUsd: null, status: "open", plan: null, openedAt: new Date(r.w.clock).toISOString(), underStopChecks: 0, signatures: [] }));
    data.rules = [{ id: "r1", text: "", understood: "", scope: { kind: "token", mint: OTHER_MINT, symbol: "OTH" }, trigger: { kind: "price_above", usd: 99 }, action: { kind: "sell", sharePct: 10 }, once: false, active: true, createdAt: "", lastFiredAt: null, firedCount: 0 }];
    r.store.put("desk", JSON.stringify(data));
    r.w.pricesAsked = [];
    await r.desk.tick();
    await r.desk.tick();
    const asked = r.w.pricesAsked.at(-1)!;
    expect(asked).toHaveLength(DESK_PRICE_TOKENS);
    expect(asked[0]).toBe(OTHER_MINT);
    expect(r.desk.state().journal.filter((e) => e.ticketId.startsWith("note:prices:"))).toHaveLength(1);
  });
});

describe("M4: passes", () => {
  it("a plan passes every minute only with something to watch, else every 30 minutes; after a revoke, a slow balance refresh only", async () => {
    const r = await plan(); // USDC only, no rules: nothing to act on
    expect((await r.desk.tick()).next).toBe(r.w.clock + IDLE_PASS_MS);
    const id = await addRule(r, { scope: TOKEN, trigger: { kind: "price_below", usd: 0.1 }, action: { kind: "buy", usd: 5 }, once: false });
    expect((await r.desk.tick()).next).toBe(r.w.clock + DESK_PASS_MS);
    await r.desk.changeRule(id, "delete");
    expect((await r.desk.tick()).next).toBe(r.w.clock + IDLE_PASS_MS);
    const b = await breakout();
    const a = await b.desk.prepareOwnerAction({ kind: "revoke" });
    expect((await b.desk.submitOwnerAction(a.body.actionId, await signWire(a.body.transaction as string, b.owner))).status).toBe(200);
    expect((await b.desk.tick()).next).toBe(b.w.clock + REVOKED_PASS_MS);
    expect(b.desk.state()).toMatchObject({ status: "problem", problem: REVOKED_WORDS });
    expect(b.desk.state().revokedAt).toBeTruthy();
  });

  it("chain RPC through the timed transport is counted, every request a retry included", async () => {
    let n = 0;
    const seen: string[] = [];
    const inner = (async (c: Parameters<RpcTransport>[0]) => {
      n++;
      if (n === 1) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      return { jsonrpc: "2.0", id: 1, result: (c.payload as { method: string }).method };
    }) as unknown as RpcTransport;
    const t = timedTransport(inner, { onRequest: (m) => seen.push(m) });
    await t({ payload: { jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [] } } as never);
    await t({ payload: { jsonrpc: "2.0", id: 2, method: "getAccountInfo", params: [] }, signal: AbortSignal.timeout(1000) } as never);
    expect(seen).toEqual(["getMultipleAccounts", "getMultipleAccounts", "getAccountInfo"]);
  });
});

describe("L2: a Breakout owner taken off the list", () => {
  it("no new copies; Breakout's exit still sells, and so do the backstops", async () => {
    const r = await breakout();
    await r.desk.onEvents([pushEvent("opened", 500)]);
    await r.desk.tick();
    expect(r.desk.state().positions.find((p) => p.tradeSeq === 500)!.status).toBe("open");
    r.following.v = false;
    // A pushed new trade isn't even taken in; one seen on the site is refused in plain words.
    expect(await r.desk.onEvents([pushEvent("opened", 501)])).toEqual({ accepted: 0 });
    r.w.site = siteBody([siteCard(502, { openedAt: new Date(r.w.clock).toISOString() })]);
    await r.desk.tick();
    let s = r.desk.state();
    expect(s.journal.some((e) => e.ticketId.startsWith("tk:501"))).toBe(false);
    expect(s.journal.find((e) => e.ticketId.startsWith("tk:502:opened"))).toMatchObject({ state: "skipped", why: "this wallet is no longer on the Danger Zone list: no new copies; sells and backstops go on" });
    await r.desk.onEvents([pushEvent("closed", 500)]);
    await r.desk.tick();
    s = r.desk.state();
    expect(s.positions.find((p) => p.tradeSeq === 500)!.status).toBe("closed");
    expect((await r.desk.prepareOwnerAction({ kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" })).status).toBe(200);
  });
});

describe("L3: gas_back", () => {
  it("sends the trading key's SOL above the fee to the owner, signed by the plan's key, and only there", async () => {
    const r = await plan();
    const trader = r.desk.planState(true).trader!.address;
    expect(r.w.lamports.get(trader)).toBe(PLAN_GAS_LAMPORTS);
    const out = await r.desk.prepareOwnerAction({ kind: "gas_back", to: "anywhere-else" } as never);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.lamports).toBe((PLAN_GAS_LAMPORTS - GAS_BACK_FEE_LAMPORTS).toString());
    const sent = r.w.sent.at(-1)!;
    expect(systemTransfers(sent.wire)).toEqual([{ from: trader, to: r.owner.address, lamports: PLAN_GAS_LAMPORTS - GAS_BACK_FEE_LAMPORTS }]);
    expect(r.w.lamports.get(trader)).toBe(GAS_BACK_FEE_LAMPORTS);
    expect(r.w.lamports.get(r.owner.address)).toBe(PLAN_GAS_LAMPORTS - GAS_BACK_FEE_LAMPORTS);
    expect(BigInt(r.desk.planState(true).trader!.solLamports)).toBe(GAS_BACK_FEE_LAMPORTS);
    // Nothing left above the fee: refused, nothing sent.
    const n = r.w.sent.length;
    expect((await r.desk.prepareOwnerAction({ kind: "gas_back" })).status).toBe(400);
    expect(r.w.sent.length).toBe(n);
    // A Breakout desk has no such thing.
    const b = await breakout();
    expect((await b.desk.prepareOwnerAction({ kind: "gas_back" })).body).toEqual({ error: "unknown action" });
  });
});

describe("L3: the gas_back signing check", () => {
  const wireOf = (payer: string, ixs: ReturnType<typeof transferSolIx>[]) =>
    getBase64EncodedWireTransaction(
      compileTransaction(
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(address(payer), m),
          (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 1n }, m),
          (m) => appendTransactionMessageInstructions(ixs, m),
        ),
      ),
    );
  it("signs only one SOL transfer, paid by and from the trading key, to the owner", async () => {
    const [key, owner, thief] = await Promise.all([newKey(), newKey(), newKey()]).then((k) => k.map((x) => x.address));
    const t = (from: string, to: string) => transferSolIx({ from: address(from), to: address(to), lamports: 1_000n });
    expect(gasBackOnly(wireOf(key, [t(key, owner)]), key, owner)).toBe(true);
    expect(gasBackOnly(wireOf(key, [t(key, thief)]), key, owner)).toBe("not from the trading key to the owner");
    expect(gasBackOnly(wireOf(key, [t(key, owner), t(key, thief)]), key, owner)).toBe("more than one instruction");
    expect(gasBackOnly(wireOf(owner, [t(key, owner)]), key, owner)).toBe("not paid by the trading key");
  });
});

describe("L7: each price reading counts once", () => {
  it("a rule's hold checks count only distinct readings: the same reading twice is one check", async () => {
    const r = await plan();
    await own(r);
    r.w.readingAt = { [BREAKOUT_MINT]: 1_000 };
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.prices_[BREAKOUT_MINT] = 0.38;
    for (let i = 0; i < 3; i++) await r.desk.tick(); // one reading, handed out three times
    expect(r.desk.state().journal.some((e) => e.ruleId === id && e.side === "sell")).toBe(false);
    r.w.readingAt = { [BREAKOUT_MINT]: 61_000 }; // a new reading
    await r.desk.tick();
    expect(r.desk.state().journal.find((e) => e.ruleId === id && e.side === "sell")).toMatchObject({ state: "landed" });
  });

  it("the stop backstop counts only distinct readings", async () => {
    const r = await breakout();
    await r.desk.onEvents([pushEvent("opened", 600)]);
    await r.desk.tick();
    r.w.prices_[BREAKOUT_MINT] = 0.44; // 2.2% under the 0.45 stop
    r.w.readingAt = { [BREAKOUT_MINT]: 5_000 };
    for (let i = 0; i < 4; i++) await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1); // only the buy: one reading is one check
    for (const at of [65_000, 125_000]) {
      r.w.readingAt = { [BREAKOUT_MINT]: at };
      await r.desk.tick();
    }
    expect(swaps(r.w)).toHaveLength(2);
    expect(r.desk.state().journal.some((e) => e.ticketId.startsWith("bs:600:stop") && e.state === "landed")).toBe(true);
  });
});

describe("L8: Token-2022 amounts that drift are refused for plans", () => {
  it("interest-bearing (10) and scaled display (25): refused for plans in plain words, still fine for Breakout copies", () => {
    for (const [ext, words] of [
      [10, "interest-bearing"],
      [25, "scaled display amount"],
    ] as const) {
      const facts = { ...mintFacts(TOKEN_PROGRAM, mintData())!, extensions: [ext] };
      const p = judgeToken(BREAKOUT_MINT, facts, GOOD_MARKET, Date.now(), { plan: true });
      expect(p.ok).toBe(false);
      expect(p.refusals[0]).toMatch(new RegExp(`^not for plans: Token-2022 ${words}`));
      expect(judgeToken(BREAKOUT_MINT, facts, GOOD_MARKET).ok).toBe(true);
    }
  });

  it("the token check and the setup refuse them", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const store = new MapStore();
    const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
    await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    w.mintAccount = async () => ({ ...mintFacts(TOKEN_PROGRAM, mintData())!, extensions: [25] });
    const p = await desk.previewTokens([BREAKOUT_MINT]);
    expect((p.body.tokens as { ok: boolean; why: string }[])[0]).toMatchObject({ ok: false, why: expect.stringMatching(/^not for plans: Token-2022 scaled display amount/) });
    const s = await desk.startSetup({ depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [BREAKOUT_MINT] });
    expect(s.status).toBe(400);
    expect(String(s.body.error)).toMatch(/not for plans: Token-2022 scaled display amount/);
  });
});
