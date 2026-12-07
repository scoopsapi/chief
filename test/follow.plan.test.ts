// "Set your plan" on the desk: the plan's own trading key (made at setup start, kept only encrypted, bound to its
// owner, never shown), buys only of the plan's listed tokens, PLAN_OPEN gating new setups only, the deposit and token
// limits, the setup-start rate limit, low gas (no buys, sales still try, a plain note), the "gas" and "tokens" owner
// actions, and Breakout desks carrying no rules at all.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBase58Decoder, getBase64Decoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, PLAN_MAX_BUY_MINTS, PLAN_MAX_DEPOSIT_USD, type FollowRule } from "../src/core/follow/contract";
import { Desk, PLAN_GAS_MIN_BUY_LAMPORTS, PLAN_GAS_MIN_SELL_LAMPORTS, PLAN_SETUP_STARTS_PER_HOUR, PLAN_CHECKS_FULL, PLAN_TOKEN_PREVIEWS_PER_HOUR, PLANS_NOT_CONFIGURED, type DeskStore } from "../src/core/follow/desk";
import { openPlanKey, planKeyRing, wrapKeyFrom, type WrappedKey } from "../src/core/follow/planKey";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, mintData, OTHER_MINT, setUpOneByOne, testWrapSecret } from "./e2e/support/follow";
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

type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey; secret: string; open: { v: boolean } };
async function planDesk(o: { w?: FakeDeskWorld; secret?: string; open?: boolean } = {}): Promise<Rig> {
  const w = o.w ?? (await FakeDeskWorld.create());
  w.prices_[OTHER_MINT] = 2;
  const owner = await newKey();
  const store = new MapStore();
  const secret = o.secret ?? testWrapSecret();
  const open = { v: o.open ?? true };
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, secret, owner.address), planOpen: () => open.v });
  return { w, desk, store, owner, secret, open };
}
/** More token addresses (any 32 bytes), for long token lists. */
const EXTRA = Array.from({ length: 6 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(40 + i)));
const AMOUNTS = { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [BREAKOUT_MINT] };
async function setUp(r: Rig, amounts: Record<string, unknown> = AMOUNTS) {
  await r.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const out = await setUpOneByOne(r.desk, r.owner, (t) => signWire(t, r.owner), (t) => r.w.simulateNow(t), amounts as typeof AMOUNTS);
  expect(out.last.status, JSON.stringify(out.last.body)).toBe(200);
  await r.desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false });
  await r.desk.tick();
  return r;
}
async function addRule(r: Rig, shape: unknown) {
  const p = await r.desk.previewRule({ rule: shape });
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  const s = await r.desk.saveRule(p.body.previewId);
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return (s.body.rule as FollowRule).id;
}
const BUY_BRK = { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 10 }, once: true };
const swaps = (w: FakeDeskWorld) => w.sent.map((x) => x.effect).filter((e) => e?.kind === "swap");
const trader = (r: Rig) => r.desk.planState(true).trader!;
/** The fee payer of a sent transaction (its first account). */
const payerOf = (wire: string) => getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes).staticAccounts[0] as string;

/** The plan key's secret, decrypted here only to look for it everywhere else, in every form it could leak in. */
async function secretForms(r: Rig): Promise<string[]> {
  const w = JSON.parse(r.store.get("planKey")!) as WrappedKey;
  const wrap = (await wrapKeyFrom(r.secret))!;
  const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const secret = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv), additionalData: new TextEncoder().encode(`plan-key:v1:${r.owner.address}:${w.address}`) }, wrap, unb64(w.ct)));
  const seed = secret.slice(0, 32);
  const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const forms = [getBase58Decoder().decode(secret), getBase58Decoder().decode(seed), getBase64Decoder().decode(secret), getBase64Decoder().decode(seed), hex(secret), hex(seed), JSON.stringify([...seed]).slice(1, -1), r.secret];
  return forms.concat(forms.map((f) => f.slice(0, 24))); // a part of one is a leak too
}

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  for (const k of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")));
});
afterEach(() => vi.restoreAllMocks());

describe("a plan's trading key", () => {
  it("is made at the setup's start, kept only encrypted, and never appears in any answer, state, transaction, store row or log line", async () => {
    const r = await planDesk();
    await r.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    expect(r.store.get("planKey")).toBeNull();
    expect(r.desk.planState(true).trader).toBeNull();
    const answers: unknown[] = [];
    const first = await r.desk.startSetup(AMOUNTS);
    answers.push(first);
    expect(r.store.get("planKey")).not.toBeNull();
    const out = await setUpOneByOne({ startSetup: async () => first, submitSetupStep: (a, b, c) => r.desk.submitSetupStep(a, b, c) }, r.owner, (t) => signWire(t, r.owner), (t) => r.w.simulateNow(t), AMOUNTS);
    answers.push(...out.answers);
    answers.push(await r.desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false }));
    await r.desk.tick();
    // The key pays for and signs a swap, so it has been used.
    const id = await addRule(r, BUY_BRK);
    await r.desk.tick();
    await r.desk.tick();
    answers.push(await r.desk.changeRule(id, "delete"), await r.desk.prepareOwnerAction({ kind: "gas", amountRaw: "1000000" }), await r.desk.prepareOwnerAction({ kind: "withdraw", mint: USDC_MINT, amountRaw: "1" }));
    expect(swaps(r.w)).toHaveLength(1);
    const t = trader(r);
    expect(payerOf(r.w.sent.at(-1)!.wire)).toBe(t.address);
    const stored = JSON.parse(r.store.get("planKey")!) as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual(["address", "ct", "iv", "v"]);
    expect(stored.address).toBe(t.address);

    const forms = await secretForms(r);
    const everything = [
      JSON.stringify(answers),
      JSON.stringify(r.desk.state()),
      JSON.stringify(r.desk.planState(true)),
      ...[...r.store.m.entries()].filter(([k]) => k !== "planKey").map(([k, v]) => `${k}=${v}`),
      r.store.get("planKey")!, // the stored key, ciphertext included: encrypted, it holds none of it
      ...r.w.sent.map((x) => x.wire),
      ...logged,
    ].join("\n");
    for (const f of forms) expect(everything.includes(f), `the key leaked (form ${forms.indexOf(f)})`).toBe(false);
  });

  it("two plan owners' keys and accounts never mix: each plan pays with its own key, and a key copied into another desk won't open", async () => {
    const w = await FakeDeskWorld.create();
    const secret = testWrapSecret();
    const a = await setUp(await planDesk({ w, secret }));
    const b = await setUp(await planDesk({ w, secret }));
    const ta = trader(a);
    const tb = trader(b);
    expect(ta.address).not.toBe(tb.address);
    expect(a.desk.state().account!.vault).not.toBe(b.desk.state().account!.vault);
    expect(a.desk.state().account!.chiefKey).toBe(ta.address);
    expect(b.desk.state().account!.chiefKey).toBe(tb.address);
    await addRule(a, BUY_BRK);
    await addRule(b, BUY_BRK);
    for (const r of [a, b]) {
      await r.desk.tick();
      await r.desk.tick();
    }
    const sent = w.sent.filter((x) => x.effect?.kind === "swap");
    expect(sent.map((x) => [payerOf(x.wire), x.effect!.vault])).toEqual([
      [ta.address, a.desk.state().account!.vault],
      [tb.address, b.desk.state().account!.vault],
    ]);
    // A's stored key, copied into B's desk: bound to A, it opens for nobody else (and B's own key is not replaced).
    const wrap = (await wrapKeyFrom(secret))!;
    const aKey = JSON.parse(a.store.get("planKey")!) as WrappedKey;
    expect(await openPlanKey(wrap, b.owner.address, aKey)).toBeNull();
    expect((await openPlanKey(wrap, a.owner.address, aKey))!.address).toBe(ta.address);
    const thief = new MapStore();
    thief.put("planKey", a.store.get("planKey")!);
    const ring = planKeyRing(thief, secret, b.owner.address);
    expect(await ring.current()).toBeNull();
    await expect(ring.ensure()).rejects.toThrow("could not be opened");
    expect(thief.get("planKey")).toBe(a.store.get("planKey")); // never overwritten
    // Another wrapping secret opens nothing either.
    expect(await openPlanKey((await wrapKeyFrom(testWrapSecret()))!, a.owner.address, aKey)).toBeNull();
  });

  it("without PLAN_KEY_WRAP no plan can start, and nothing is stored", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const store = new MapStore();
    const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, undefined, owner.address), planOpen: () => true });
    await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    await expect(desk.startSetup(AMOUNTS)).rejects.toThrow(PLANS_NOT_CONFIGURED);
    expect(store.get("planKey")).toBeNull();
    expect(await wrapKeyFrom("not base64 at all")).toBeNull();
    expect(await wrapKeyFrom(btoa("too short"))).toBeNull();
  });
});

describe("what a plan may buy", () => {
  it("a rule can't buy a token the plan doesn't list: refused at preview, and at the buy if one got past", async () => {
    const r = await setUp(await planDesk());
    const p = await r.desk.previewRule({ rule: { ...BUY_BRK, scope: { kind: "token", mint: OTHER_MINT, symbol: "OTH" } } });
    expect(p.body.ok).toBe(false);
    expect(String(p.body.why)).toMatch(/only buy the tokens it lists/);
    // Planted straight into storage (past the preview): the buy itself refuses, and nothing is sent.
    const data = JSON.parse(r.store.get("desk")!);
    data.rules = [{ id: "planted", text: "", understood: "", scope: { kind: "token", mint: OTHER_MINT, symbol: "OTH" }, trigger: { kind: "price_below", usd: 3 }, action: { kind: "buy", usd: 5 }, once: false, active: true, createdAt: new Date(r.w.clock).toISOString(), lastFiredAt: null, firedCount: 0 }];
    r.store.put("desk", JSON.stringify(data));
    await r.desk.tick();
    await r.desk.tick();
    expect(r.desk.state().journal.find((e) => e.ruleId === "planted" && e.side === "buy")).toMatchObject({ state: "refused", why: "this plan can only buy the tokens it lists" });
    expect(swaps(r.w)).toHaveLength(0);
    // And the (fake) chain's buy permission refuses to build one too.
    await expect(r.w.chain().policySwap({ account: r.desk.state().account!, side: "buy", swap: { inputMint: USDC_MINT, outputMint: OTHER_MINT, inAmount: "1", outAmount: "1" }, memo: "x", computeUnits: 1, microLamports: 1 })).rejects.toThrow("does not list this token");
  });

  it("the token list: 1 to PLAN_MAX_BUY_MINTS tokens, no USDC, no repeats, each passing the token rules", async () => {
    const r = await planDesk();
    await r.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    const many = Array.from({ length: PLAN_MAX_BUY_MINTS + 1 }, (_, i) => getBase58Decoder().decode(new Uint8Array(32).fill(i + 1)));
    for (const buyMints of [[], many, [USDC_MINT], [BREAKOUT_MINT, BREAKOUT_MINT], "x", [12]]) {
      const s = await r.desk.startSetup({ ...AMOUNTS, buyMints });
      expect(s.status, JSON.stringify(buyMints)).toBe(400);
    }
    r.w.mint = null; // no mint account: fails the token rules
    expect((await r.desk.startSetup(AMOUNTS)).status).toBe(400);
    expect(r.store.get("planKey")).toBeNull(); // nothing made for a refused start
  });

  it("the deposit cap and the caps inside it", async () => {
    const r = await planDesk();
    await r.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    const bad = [
      { ...AMOUNTS, depositUsd: PLAN_MAX_DEPOSIT_USD + 1 },
      { ...AMOUNTS, depositUsd: 0 },
      { ...AMOUNTS, depositUsd: 20, usdcDailyCapUsd: 21, perSwapMaxUsd: 5 },
      { ...AMOUNTS, usdcDailyCapUsd: 10, perSwapMaxUsd: 11 },
      { ...AMOUNTS, depositUsd: "50" },
    ];
    for (const a of bad) expect((await r.desk.startSetup(a)).status, JSON.stringify(a)).toBe(400);
    const ok = await r.desk.startSetup({ ...AMOUNTS, depositUsd: PLAN_MAX_DEPOSIT_USD });
    expect(ok.status).toBe(200);
  });

  it("setup starts are rate-limited per wallet", async () => {
    const r = await planDesk();
    await r.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    for (let i = 0; i < PLAN_SETUP_STARTS_PER_HOUR; i++) expect((await r.desk.startSetup(AMOUNTS)).status).toBe(200);
    expect((await r.desk.startSetup(AMOUNTS)).status).toBe(429);
    r.w.clock += 3_600_001;
    expect((await r.desk.startSetup(AMOUNTS)).status).toBe(200);
  });
});

describe("PLAN_OPEN", () => {
  it("closed: no new setup; a plan already running still sells, withdraws and stops", async () => {
    const closed = await planDesk({ open: false });
    await closed.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    const refused = await closed.desk.startSetup(AMOUNTS);
    expect(refused.status).toBe(403);
    expect(closed.store.get("planKey")).toBeNull();

    const r = await setUp(await planDesk());
    await addRule(r, BUY_BRK);
    await r.desk.tick();
    await r.desk.tick();
    r.open.v = false;
    const sell = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 60_000).toISOString() }, action: { kind: "sell", sharePct: 100 }, once: true });
    r.w.clock += 60_000;
    await r.desk.tick();
    expect(r.desk.state().journal.find((e) => e.ruleId === sell && e.side === "sell")).toMatchObject({ state: "landed" });
    for (const body of [{ kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" }, { kind: "stop" }, { kind: "revoke" }]) expect((await r.desk.prepareOwnerAction(body)).status, JSON.stringify(body)).toBe(200);
  });
});

describe("gas on the plan's trading key", () => {
  it("setup sends the trading key its gas; too little: no buys and a plain note; sales still try with their own note; topped up, buys come back", async () => {
    const r = await setUp(await planDesk());
    const t = trader(r);
    expect(BigInt(t.solLamports)).toBe(PLAN_GAS_LAMPORTS);
    r.w.lamports.set(t.address, PLAN_GAS_MIN_BUY_LAMPORTS - 1n);
    await addRule(r, { ...BUY_BRK, once: false });
    await r.desk.tick();
    await r.desk.tick();
    let s = r.desk.state();
    expect(swaps(r.w)).toHaveLength(0);
    const notes = s.journal.filter((e) => e.ticketId.startsWith("note:gas:buy"));
    expect(notes).toHaveLength(1); // once, not every minute
    expect(notes[0].why).toMatch(/too little for fees: no buys until you top it up/);
    // Another buy a minute later, still on low gas: skipped again, but no second note.
    await addRule(r, BUY_BRK);
    for (let i = 0; i < 2; i++) {
      r.w.clock += 60_000;
      await r.desk.tick();
    }
    s = r.desk.state();
    expect(s.journal.filter((e) => e.side === "buy" && e.state === "skipped")).toHaveLength(2);
    expect(s.journal.filter((e) => e.ticketId.startsWith("note:gas:buy"))).toHaveLength(1);

    // Topped up with the owner's "gas" action: buys come back.
    const g = await r.desk.prepareOwnerAction({ kind: "gas", amountRaw: "50000000" });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const done = await r.desk.submitOwnerAction(g.body.actionId, await signWire(g.body.transaction as string, r.owner));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(BigInt(trader(r).solLamports)).toBe(PLAN_GAS_MIN_BUY_LAMPORTS - 1n + 50_000_000n);
    // The skipped buy used that rule's trigger (as a paused one does); a new rule buys.
    await addRule(r, BUY_BRK);
    await r.desk.tick();
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1);

    // Almost nothing left: a sale still tries (and here lands), with the note saying gas may block it.
    r.w.lamports.set(t.address, PLAN_GAS_MIN_SELL_LAMPORTS - 1n);
    await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 60_000).toISOString() }, action: { kind: "sell", sharePct: 100 }, once: true });
    r.w.clock += 60_000;
    const before = swaps(r.w).filter((e) => e!.side === "sell").length;
    await r.desk.tick();
    s = r.desk.state();
    expect(swaps(r.w).filter((e) => e!.side === "sell").length).toBe(before + 1);
    expect(s.journal.find((e) => e.ticketId.startsWith("note:gas:sell"))!.why).toMatch(/sales keep trying, but one may be blocked by gas/);
  });

  it("the gas action: plans only, at most 1 SOL a time, a whole number of lamports", async () => {
    const r = await setUp(await planDesk());
    for (const amountRaw of ["0", "1000000001", "1.5", "-1", undefined]) expect((await r.desk.prepareOwnerAction({ kind: "gas", amountRaw })).status, String(amountRaw)).toBe(400);
    expect((await r.desk.prepareOwnerAction({ kind: "gas", amountRaw: "1000000000" })).status).toBe(200);
  });
});

describe("the plan's token names on the page", () => {
  it("names every token the plan may buy from the token check's answer, whether or not the plan holds it, with no new read", async () => {
    const r = await setUp(await planDesk());
    // Nothing held yet: before the check, no name is known, and the state says so with nulls rather than guessing.
    expect(r.desk.planState(true).vaultBalances.some((b) => b.mint === BREAKOUT_MINT && b.amountRaw !== "0")).toBe(false);
    r.w.names[BREAKOUT_MINT] = { symbol: "BRK", name: "Breakout Token" };
    expect((await r.desk.previewTokens([BREAKOUT_MINT])).status).toBe(200);
    const reads = r.w.calls.cg;
    const s = r.desk.planState(true);
    expect(s.buyTokens).toEqual([{ mint: BREAKOUT_MINT, symbol: "BRK", name: "Breakout Token" }]);
    // Reading the state again reads nothing from CoinGecko.
    r.desk.planState(true);
    expect(r.w.calls.cg).toBe(reads);
  });
});

describe("the tokens action", () => {
  const sign = (r: Rig, t: unknown) => signWire(t as string, r.owner);
  it("a short list in one step: the chain's account (a new buy permission) is stored once it lands, and only then used", async () => {
    const r = await setUp(await planDesk());
    const oth = { ...BUY_BRK, scope: { kind: "token", mint: OTHER_MINT, symbol: "OTH" }, trigger: { kind: "price_below", usd: 2.2 } };
    expect((await r.desk.previewRule({ rule: oth })).body.ok).toBe(false);
    expect((await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [] })).status).toBe(400);
    const before = r.desk.state().account!;
    const a = await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT] });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.more).toBeUndefined();
    expect(r.desk.state().account).toEqual(before); // not before it lands
    expect((await r.desk.previewRule({ rule: oth })).body.ok).toBe(false);
    const done = await r.desk.submitOwnerAction(a.body.actionId, await sign(r, a.body.transaction));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const after = r.desk.state().account!;
    expect(after.buyMints).toEqual([BREAKOUT_MINT, OTHER_MINT]);
    expect(after.buyPolicy).not.toBe(before.buyPolicy); // the chain's new permission, as it returned it
    expect(r.desk.state().status).toBe("watching");
    expect((await r.desk.previewRule({ rule: oth })).body.ok).toBe(true);
  });

  it("a long list in two steps (more): no buys between them, sells go on, only the same list finishes it, then the new list is used", async () => {
    const r = await setUp(await planDesk());
    await addRule(r, BUY_BRK);
    await r.desk.tick();
    await r.desk.tick(); // a $10 BRK holding
    const list = [BREAKOUT_MINT, OTHER_MINT, ...EXTRA.slice(0, 3)]; // 5: more than fit with the removal
    const before = r.desk.state().account!;
    const first = await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: list });
    expect(first.body.more).toBe(true);
    const sent1 = await r.desk.submitOwnerAction(first.body.actionId, await sign(r, first.body.transaction));
    expect(sent1.body).toMatchObject({ ok: true, more: true });
    let s = r.desk.state();
    expect(s.account).toEqual(before); // nothing new stored yet
    expect(s.status).toBe("watching"); // the missing old permission is expected, not a problem
    expect(s.journal.find((e) => e.ticketId.startsWith("note:tokens:"))!.why).toMatch(/^Step 1 of 2 of your token change landed/);
    // A different list now: refused; the half-done change stays.
    const other = await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT] });
    expect(other.status).toBe(409);
    expect(String(other.body.error)).toMatch(/half done/);
    // No buys meanwhile; a rule that sells still sells.
    await addRule(r, { ...BUY_BRK, action: { kind: "buy", usd: 3 } });
    await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 60_000).toISOString() }, action: { kind: "sell", sharePct: 50 }, once: true });
    r.w.clock += 60_000;
    await r.desk.tick();
    await r.desk.tick();
    s = r.desk.state();
    expect(s.journal.filter((e) => e.side === "buy" && e.state === "skipped").map((e) => e.why)).toContain("the plan's token list is being changed: no buys until the change is in place; sells go on");
    expect(swaps(r.w).filter((e) => e!.side === "buy")).toHaveLength(1);
    expect(swaps(r.w).filter((e) => e!.side === "sell")).toHaveLength(1);
    // The same list (any order) finishes it: the chain's account is stored, the new list is used.
    const second = await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [...list].reverse() });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.more).toBeUndefined();
    expect((await r.desk.submitOwnerAction(second.body.actionId, await sign(r, second.body.transaction))).status).toBe(200);
    s = r.desk.state();
    expect([...s.account!.buyMints!].sort()).toEqual([...list].sort());
    expect(s.account!.buyPolicy).not.toBe(before.buyPolicy);
    const oth = { ...BUY_BRK, scope: { kind: "token", mint: OTHER_MINT, symbol: "OTH" }, trigger: { kind: "price_below", usd: 2.2 } };
    await addRule(r, oth);
    await r.desk.tick();
    await r.desk.tick();
    expect(swaps(r.w).filter((e) => e!.side === "buy" && e!.out === OTHER_MINT)).toHaveLength(1);
  });

  it("a token change whose end isn't known: no buys and no new change until Solana says it landed, then stored", async () => {
    const r = await setUp(await planDesk());
    const a = await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT, OTHER_MINT] });
    r.w.sendPlan = ["lost"];
    const sent = await r.desk.submitOwnerAction(a.body.actionId, await sign(r, a.body.transaction));
    expect(sent.status).toBe(202);
    expect(r.desk.state().account!.buyMints).toEqual([BREAKOUT_MINT]);
    expect((await r.desk.prepareOwnerAction({ kind: "tokens", buyMints: [OTHER_MINT] })).status).toBe(409);
    // It did land after all.
    const last = r.w.sent.at(-1)!;
    r.w.landed.set(last.signature, true);
    r.w.apply(last.effect);
    await r.desk.tick();
    expect(r.desk.state().account!.buyMints).toEqual([BREAKOUT_MINT, OTHER_MINT]);
  });
});

describe("a paused plan", () => {
  it("makes no rule buys; rules that sell keep running", async () => {
    const r = await setUp(await planDesk());
    await addRule(r, BUY_BRK);
    await r.desk.tick();
    await r.desk.tick();
    await r.desk.setSettings({ paused: true });
    expect(r.desk.planState(true).status).toBe("paused");
    await addRule(r, { ...BUY_BRK, action: { kind: "buy", usd: 3 } });
    await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 60_000).toISOString() }, action: { kind: "sell", sharePct: 100 }, once: true });
    r.w.clock += 60_000;
    await r.desk.tick();
    await r.desk.tick();
    const s = r.desk.state();
    expect(s.journal.find((e) => e.side === "buy" && e.state === "skipped")!.why).toBe("you paused the plan: no rule buys; rules that sell keep running");
    expect(swaps(r.w).filter((e) => e!.side === "buy")).toHaveLength(1);
    expect(swaps(r.w).filter((e) => e!.side === "sell")).toHaveLength(1);
  });
});

describe("checking tokens before a plan (tokens/preview)", () => {
  it("only for a wallet plans are open to, after it accepted the warning; nothing is looked up otherwise", async () => {
    const closed = await planDesk({ open: false });
    await closed.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    const cg0 = closed.w.calls.cg;
    expect((await closed.desk.previewTokens([BREAKOUT_MINT])).body).toEqual({ error: "Plans are closed during the beta." });
    const fresh = await planDesk();
    expect((await fresh.desk.previewTokens([BREAKOUT_MINT])).status).toBe(409); // not accepted yet
    expect(closed.w.calls.cg).toBe(cg0);
    expect(fresh.w.calls.cg).toBe(0);
  });

  it("a global daily cap on token checks across all wallets: previews, setups and token changes share it", async () => {
    const w = await FakeDeskWorld.create();
    w.checksLeft = 3;
    const a = await planDesk({ w });
    await a.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    expect((await a.desk.previewTokens([BREAKOUT_MINT, OTHER_MINT])).status).toBe(200); // 2 used
    const b = await planDesk({ w }); // another wallet, the same day
    await b.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    const cg0 = w.calls.cg;
    const full = await b.desk.previewTokens([BREAKOUT_MINT, OTHER_MINT]);
    expect(full).toEqual({ status: 429, body: { error: PLAN_CHECKS_FULL } });
    expect(w.calls.cg).toBe(cg0); // nothing looked up
    expect((await b.desk.startSetup({ ...AMOUNTS, buyMints: [BREAKOUT_MINT, OTHER_MINT] })).status).toBe(429);
    expect((await b.desk.startSetup(AMOUNTS)).status).toBe(200); // the last one
  });

  it("names each token and runs the buy token rules; refuses bad addresses, USDC and repeats; saves nothing", async () => {
    const r = await planDesk();
    await r.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    const before = JSON.stringify([...r.store.m.entries()].filter(([k]) => k !== "desk"));
    const out = await r.desk.previewTokens([BREAKOUT_MINT, "not-a-mint", USDC_MINT, BREAKOUT_MINT]);
    expect(out.status).toBe(200);
    expect(out.body.tokens).toEqual([
      { mint: BREAKOUT_MINT, ok: true, symbol: "BRK", name: "Breakout Token", why: null },
      { mint: "not-a-mint", ok: false, symbol: null, name: null, why: "not a token address" },
      { mint: USDC_MINT, ok: false, symbol: "USDC", name: "USD Coin", why: "USDC is what the plan pays with, not a token it buys" },
      { mint: BREAKOUT_MINT, ok: false, symbol: null, name: null, why: "named twice" },
    ]);
    r.w.mint = mintData({ freezeAuthority: true });
    expect((await r.desk.previewTokens([OTHER_MINT])).body.tokens).toEqual([{ mint: OTHER_MINT, ok: false, symbol: "BRK", name: "Breakout Token", why: "not clean: someone can still freeze it" }]);
    r.w.budgetOut = true;
    expect(((await r.desk.previewTokens([OTHER_MINT])).body.tokens as { why: string }[])[0].why).toMatch(/budget is used up/);
    for (const bad of [[], "x", Array.from({ length: PLAN_MAX_BUY_MINTS + 1 }, () => BREAKOUT_MINT)]) expect((await r.desk.previewTokens(bad)).status).toBe(400);
    expect(r.desk.state().account).toBeNull();
    expect(r.store.get("planKey")).toBeNull();
    expect(JSON.stringify([...r.store.m.entries()].filter(([k]) => k !== "desk"))).toBe(before);
  });

  it("a few an hour per wallet; plans only", async () => {
    const r = await planDesk();
    await r.desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    for (let i = 0; i < PLAN_TOKEN_PREVIEWS_PER_HOUR; i++) expect((await r.desk.previewTokens([BREAKOUT_MINT])).status).toBe(200);
    expect((await r.desk.previewTokens([BREAKOUT_MINT])).status).toBe(429);
    r.w.clock += 3_600_001;
    expect((await r.desk.previewTokens([BREAKOUT_MINT])).status).toBe(200);
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const breakout = new Desk(new MapStore(), w, w.chain(), owner.address);
    expect((await breakout.previewTokens([BREAKOUT_MINT])).status).toBe(404);
  });
});

describe("Breakout desks have no rules", () => {
  it("every rule route answers 404, and rules stored before the split are dropped (queued rule buys too)", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const store = new MapStore();
    const desk = new Desk(store, w, w.chain(), owner.address);
    await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
    expect((await desk.previewRule({ rule: BUY_BRK })).status).toBe(404);
    expect((await desk.saveRule("x")).status).toBe(404);
    expect((await desk.changeRule("x", "delete")).status).toBe(404);
    // An old Breakout desk with rules stored from before plans existed: loaded, they are gone and never run.
    const data = JSON.parse(store.get("desk")!);
    data.rules = [{ id: "old", text: "", understood: "", ...BUY_BRK, active: true, createdAt: "", lastFiredAt: null, firedCount: 0 }];
    data.ruleMem = { old: { holds: 2 } };
    data.rulePreviews = { p1: { at: "", shape: BUY_BRK } };
    store.put("desk", JSON.stringify(data));
    expect(desk.state().rules).toEqual([]);
    await desk.tick();
    expect(w.sent).toHaveLength(0);
    const after = JSON.parse(store.get("desk")!);
    expect(after.rules ?? []).toEqual([]);
    // And the gas and tokens actions are plans' only, even on a set-up Breakout account.
    const out = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t));
    expect(out.last.status).toBe(200);
    expect(desk.state().account).not.toBeNull();
    expect((await desk.prepareOwnerAction({ kind: "gas", amountRaw: "1" })).body).toEqual({ error: "unknown action" });
    expect((await desk.prepareOwnerAction({ kind: "tokens", buyMints: [BREAKOUT_MINT] })).body).toEqual({ error: "unknown action" });
  });
});
