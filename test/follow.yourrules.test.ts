// "Your rules": checking a rule (the valid combinations, the limits), the restatement, reading words, the evaluation
// (each trigger, hold checks, re-arming, once), and a plan desk carrying rules out in the fake world, on the plan
// account's own holdings (rules exist only on plans: a Breakout desk has none).
import { describe, expect, it } from "vitest";
import { FOLLOW_DEFAULTS, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, MAX_RULES, RULE_HOLD_CHECKS, RULE_REARM_PCT, type FollowRule, type FollowState } from "../src/core/follow/contract";
import { Desk, type DeskStore } from "../src/core/follow/desk";
import { fakeEffect } from "../src/core/follow/fakeChain";
import { evaluateRule, freshMemory, isoWeek, readRuleWords, understoodRule, validateRule, type RuleHolding } from "../src/core/follow/ownerRules";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, fakeRuleReader, mintData, pushEvent, setUpOneByOne, testWrapSecret } from "./e2e/support/follow";
import { planKeyRing } from "../src/core/follow/planKey";
import { newKey, signWire, type TestKey } from "./e2e/support/keys";
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";
import { shortTicketId } from "../src/core/follow/tickets";

/** The memo texts a transaction carries. */
function memosOf(wire: string): string[] {
  const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes);
  if (m.version !== 0) return [];
  return m.instructions.filter((ix) => m.staticAccounts[ix.programAddressIndex] === MEMO_PROGRAM_ADDRESS).map((ix) => new TextDecoder().decode(ix.data ?? new Uint8Array()));
}

const LIMITS = { settings: { ...FOLLOW_DEFAULTS, perTradeUsd: 10, perDayUsd: 30, maxOpenUsd: 50 }, perSwapMaxUsd: 25, usdcDailyCapUsd: 50 };
const NOW = Date.parse("2026-12-06T12:00:00.000Z"); // a Sunday
const TOKEN = { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" } as const;
const ok = (x: unknown) => {
  const v = validateRule(x, LIMITS, NOW);
  if ("why" in v) throw new Error(v.why);
  return v.shape;
};
const why = (x: unknown) => {
  const v = validateRule(x, LIMITS, NOW);
  return "why" in v ? v.why : null;
};

describe("checking a rule", () => {
  it("accepts exactly the contract's combinations", () => {
    for (const trigger of [{ kind: "drawdown_from_cost", pct: 20 }, { kind: "gain_from_cost", pct: 50 }, { kind: "at_time", at: "2026-12-10T15:00:00Z" }]) {
      ok({ scope: { kind: "any_token" }, trigger, action: { kind: "sell", sharePct: 50 }, once: false });
      ok({ scope: TOKEN, trigger, action: { kind: "sell", sharePct: 100 }, once: true });
    }
    ok({ scope: { kind: "any_token" }, trigger: { kind: "max_share", pct: 40 }, action: { kind: "trim_to", pct: 25 }, once: false });
    ok({ scope: TOKEN, trigger: { kind: "price_below", usd: 0.4 }, action: { kind: "sell", sharePct: 100 }, once: false });
    ok({ scope: TOKEN, trigger: { kind: "price_above", usd: 0.9 }, action: { kind: "sell", sharePct: 30 }, once: false });
    ok({ scope: TOKEN, trigger: { kind: "price_below", usd: 0.4 }, action: { kind: "buy", usd: 5 }, once: false });
    ok({ scope: TOKEN, trigger: { kind: "weekly", weekday: 1, hourUtc: 14 }, action: { kind: "buy", usd: 5 }, once: false });
  });
  it("refuses every other combination", () => {
    expect(why({ scope: { kind: "any_token" }, trigger: { kind: "price_below", usd: 1 }, action: { kind: "sell", sharePct: 10 }, once: false })).toBe("A price rule names one token.");
    expect(why({ scope: TOKEN, trigger: { kind: "gain_from_cost", pct: 10 }, action: { kind: "buy", usd: 5 }, once: false })).toBe("A buy rule fires on a price going under a line, or every week.");
    expect(why({ scope: { kind: "any_token" }, trigger: { kind: "weekly", weekday: 1, hourUtc: 1 }, action: { kind: "buy", usd: 5 }, once: false })).toBe("A buy rule names one token.");
    expect(why({ scope: TOKEN, trigger: { kind: "weekly", weekday: 1, hourUtc: 1 }, action: { kind: "sell", sharePct: 10 }, once: false })).toBe("A weekly rule only buys.");
    expect(why({ scope: TOKEN, trigger: { kind: "max_share", pct: 40 }, action: { kind: "sell", sharePct: 10 }, once: false })).toBe("A share-of-account rule trims down to a share.");
    expect(why({ scope: TOKEN, trigger: { kind: "gain_from_cost", pct: 40 }, action: { kind: "trim_to", pct: 10 }, once: false })).toBe("Trimming down to a share goes with a share-of-account trigger.");
    expect(why({ scope: TOKEN, trigger: { kind: "max_share", pct: 40 }, action: { kind: "trim_to", pct: 45 }, once: false })).toBe("Trim down to a share below the line that sets it off.");
    expect(why({ scope: TOKEN, trigger: { kind: "price_above", usd: 1 }, action: { kind: "buy", usd: 5 }, once: false })).toMatch(/^A buy rule fires/);
    expect(why({ scope: { kind: "token", mint: USDC_MINT }, trigger: { kind: "gain_from_cost", pct: 5 }, action: { kind: "sell", sharePct: 5 }, once: false })).toMatch(/USDC/);
    expect(why({ scope: TOKEN, trigger: { kind: "send", pct: 5 }, action: { kind: "sell", sharePct: 5 }, once: false })).toMatch(/trigger/);
    expect(why({ scope: TOKEN, trigger: { kind: "gain_from_cost", pct: 5 }, action: { kind: "sell", sharePct: 5 } })).toMatch(/once/);
  });
  it("keeps every number in range: shares, prices, times, buys within the limits and caps", () => {
    expect(why({ scope: TOKEN, trigger: { kind: "drawdown_from_cost", pct: 100 }, action: { kind: "sell", sharePct: 5 }, once: false })).toMatch(/between 1% and 99%/);
    expect(why({ scope: TOKEN, trigger: { kind: "gain_from_cost", pct: 5 }, action: { kind: "sell", sharePct: 0 }, once: false })).toMatch(/between 1% and 100%/);
    expect(why({ scope: TOKEN, trigger: { kind: "price_below", usd: -1 }, action: { kind: "sell", sharePct: 5 }, once: false })).toMatch(/positive/);
    expect(why({ scope: TOKEN, trigger: { kind: "at_time", at: "2026-12-01T00:00:00Z" }, action: { kind: "sell", sharePct: 5 }, once: false })).toBe("That time has already passed.");
    expect(why({ scope: TOKEN, trigger: { kind: "at_time", at: "2028-12-01T00:00:00Z" }, action: { kind: "sell", sharePct: 5 }, once: false })).toMatch(/more than a year/);
    expect(why({ scope: TOKEN, trigger: { kind: "weekly", weekday: 7, hourUtc: 1 }, action: { kind: "buy", usd: 5 }, once: false })).toMatch(/weekday/);
    expect(why({ scope: TOKEN, trigger: { kind: "price_below", usd: 1 }, action: { kind: "buy", usd: 11 }, once: false })).toBe("A buy can be at most $10.00: your limits per trade and per day, and the account's caps.");
    expect(why({ scope: TOKEN, trigger: { kind: "price_below", usd: 1 }, action: { kind: "buy", usd: 0.5 }, once: false })).toMatch(/minimum/);
    expect(validateRule({ scope: TOKEN, trigger: { kind: "price_below", usd: 1 }, action: { kind: "buy", usd: 10 }, once: false }, { ...LIMITS, perSwapMaxUsd: 4 }, NOW)).toEqual({ why: "A buy can be at most $4.00: your limits per trade and per day, and the account's caps." });
  });
  it("restates the rule in plain words", () => {
    expect(understoodRule(ok({ scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 }, once: false }))).toBe(
      `When any token the account holds is down 20% or more from what the account paid (it must hold for ${RULE_HOLD_CHECKS} one-minute checks in a row), Chief will sell all of that token. Once per holding: again only after the holding was sold out and bought again. Sales go into the account's USDC, Breakout's copies included.`,
    );
    expect(understoodRule(ok({ scope: TOKEN, trigger: { kind: "weekly", weekday: 1, hourUtc: 14 }, action: { kind: "buy", usd: 5 }, once: false }))).toMatch(/^Every Monday at 14:00 UTC, Chief will buy \$5\.00 of BRK\. Once a week\. Every buy passes/);
  });
});

const rule = (shape: ReturnType<typeof ok>): FollowRule => ({ id: "r1", text: "", understood: "", ...shape, active: true, createdAt: "", lastFiredAt: null, firedCount: 0 });
const holding = (o: Partial<RuleHolding> = {}): RuleHolding => ({ mint: BREAKOUT_MINT, symbol: "BRK", valueUsd: 5, priceUsd: 0.5, costUsd: 5, bought: true, ...o });

describe("evaluating a rule", () => {
  it("a price-based sale fires only after the condition holds for two checks in a row, with one note while it waits", () => {
    const r = rule(ok({ scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 50 }, once: false }));
    const ctx = (value: number) => ({ holdings: [holding({ valueUsd: value })], accountValueUsd: 100, prices: {}, now: NOW });
    let e = evaluateRule(r, freshMemory(), ctx(4.1)); // down 18%
    expect(e.firings).toEqual([]);
    e = evaluateRule(r, e.mem, ctx(3.9)); // down 22%: first check
    expect(e.firings).toEqual([]);
    expect(e.notes.map((n) => n.why)).toEqual(["rule waiting: the price must hold one more minute"]);
    let again = evaluateRule(r, e.mem, ctx(4.5)); // back up: the count starts over
    again = evaluateRule(r, again.mem, ctx(3.9));
    expect(again.firings).toEqual([]);
    e = evaluateRule(r, again.mem, ctx(3.8));
    expect(e.firings).toEqual([{ mint: BREAKOUT_MINT, symbol: "BRK", kind: "sell", sharePct: 50 }]);
    // Once per holding: no second firing while it is held, even still down.
    e = evaluateRule(r, e.mem, ctx(3.0));
    e = evaluateRule(r, e.mem, ctx(3.0));
    expect(e.firings).toEqual([]);
    // Sold out, then bought again: armed again.
    e = evaluateRule(r, e.mem, { holdings: [], accountValueUsd: 100, prices: {}, now: NOW });
    e = evaluateRule(r, e.mem, ctx(3.0));
    e = evaluateRule(r, e.mem, ctx(3.0));
    expect(e.firings).toHaveLength(1);
  });
  it("gain, price lines and share of the account fire when they should, and not before", () => {
    const fire2 = (r: FollowRule, h: RuleHolding, acct = 100) => {
      const a = evaluateRule(r, freshMemory(), { holdings: [h], accountValueUsd: acct, prices: {}, now: NOW });
      return evaluateRule(r, a.mem, { holdings: [h], accountValueUsd: acct, prices: {}, now: NOW }).firings;
    };
    const gain = rule(ok({ scope: TOKEN, trigger: { kind: "gain_from_cost", pct: 50 }, action: { kind: "sell", sharePct: 100 }, once: false }));
    expect(fire2(gain, holding({ valueUsd: 7.4 }))).toEqual([]);
    expect(fire2(gain, holding({ valueUsd: 7.5 }))).toHaveLength(1);
    const below = rule(ok({ scope: TOKEN, trigger: { kind: "price_below", usd: 0.4 }, action: { kind: "sell", sharePct: 100 }, once: false }));
    expect(fire2(below, holding({ priceUsd: 0.41 }))).toEqual([]);
    expect(fire2(below, holding({ priceUsd: 0.4 }))).toHaveLength(1);
    const above = rule(ok({ scope: TOKEN, trigger: { kind: "price_above", usd: 0.6 }, action: { kind: "sell", sharePct: 25 }, once: false }));
    expect(fire2(above, holding({ priceUsd: 0.59 }))).toEqual([]);
    expect(fire2(above, holding({ priceUsd: 0.6 }))).toEqual([{ mint: BREAKOUT_MINT, symbol: "BRK", kind: "sell", sharePct: 25 }]);
    const share = rule(ok({ scope: { kind: "any_token" }, trigger: { kind: "max_share", pct: 40 }, action: { kind: "trim_to", pct: 25 }, once: false }));
    expect(fire2(share, holding({ valueUsd: 40 }))).toEqual([]);
    // 50 of 100: sell down to 25, half of it.
    expect(fire2(share, holding({ valueUsd: 50 }))).toEqual([{ mint: BREAKOUT_MINT, symbol: "BRK", kind: "sell", sharePct: 50 }]);
  });
  it("a cost rule doesn't fire on an unknown cost, and holdings the desk didn't buy aren't traded (one note each)", () => {
    const r = rule(ok({ scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 10 }, action: { kind: "sell", sharePct: 100 }, once: false }));
    let e = evaluateRule(r, freshMemory(), { holdings: [holding({ costUsd: null, valueUsd: 1 }), holding({ mint: USDC_MINT.replace("E", "F"), symbol: "GIFT", bought: false })], accountValueUsd: 10, prices: {}, now: NOW });
    expect(e.notes.map((n) => n.why)).toEqual(["the account's cost of BRK isn't known, so a rule on its cost doesn't fire", "GIFT wasn't bought by the desk (it came into the account another way), so rules don't trade it; withdraw it from the controls if you like"]);
    e = evaluateRule(r, e.mem, { holdings: [holding({ costUsd: null, valueUsd: 1 })], accountValueUsd: 10, prices: {}, now: NOW });
    expect(e.notes).toEqual([]);
    expect(e.firings).toEqual([]);
  });
  it("at_time fires once at or after its time, with no hold checks", () => {
    const r = rule(ok({ scope: { kind: "any_token" }, trigger: { kind: "at_time", at: "2026-12-06T13:00:00Z" }, action: { kind: "sell", sharePct: 100 }, once: false }));
    expect(evaluateRule(r, freshMemory(), { holdings: [holding()], accountValueUsd: 100, prices: {}, now: NOW }).firings).toEqual([]);
    expect(evaluateRule(r, freshMemory(), { holdings: [holding()], accountValueUsd: 100, prices: {}, now: NOW + 3_600_000 }).firings).toHaveLength(1);
  });
  it("a price_below buy re-arms only after the price is back 5% above its line", () => {
    const r = rule(ok({ scope: TOKEN, trigger: { kind: "price_below", usd: 0.4 }, action: { kind: "buy", usd: 5 }, once: false }));
    const at = (price: number, mem = freshMemory()) => evaluateRule(r, mem, { holdings: [], accountValueUsd: 100, prices: { [BREAKOUT_MINT]: price }, now: NOW });
    let e = at(0.39);
    e = at(0.39, e.mem);
    expect(e.firings).toEqual([{ mint: BREAKOUT_MINT, symbol: "BRK", kind: "buy", usd: 5, priceUsd: 0.39 }]);
    for (const p of [0.38, 0.38, 0.41, 0.419, 0.38, 0.38]) {
      e = at(p, e.mem);
      expect(e.firings, `at ${p}`).toEqual([]);
    }
    e = at(0.4 * (1 + RULE_REARM_PCT / 100), e.mem); // re-armed
    e = at(0.39, e.mem);
    e = at(0.39, e.mem);
    expect(e.firings).toHaveLength(1);
  });
  it("a weekly buy fires once per week, on its weekday at or after its hour", () => {
    const r = rule(ok({ scope: TOKEN, trigger: { kind: "weekly", weekday: 0, hourUtc: 12 }, action: { kind: "buy", usd: 5 }, once: false }));
    const at = (ms: number, mem = freshMemory()) => evaluateRule(r, mem, { holdings: [], accountValueUsd: 100, prices: { [BREAKOUT_MINT]: 0.5 }, now: ms });
    expect(at(NOW - 3_600_000).firings).toEqual([]); // 11:00 on Sunday
    let e = at(NOW);
    expect(e.firings).toHaveLength(1);
    expect(e.mem.week).toBe(isoWeek(NOW));
    e = at(NOW + 3_600_000, e.mem);
    expect(e.firings).toEqual([]);
    expect(at(NOW + 7 * 86_400_000, e.mem).firings).toHaveLength(1);
  });
});

describe("reading the owner's words", () => {
  const tokens = [{ mint: BREAKOUT_MINT, symbol: "BRK" }];
  it("turns words into one checked rule, the restatement written by code", async () => {
    const { reader, asked } = fakeRuleReader(() => ({ decision: "rule", trigger: "drawdown_from_cost", number: 25, at: "", weekday: -1, hour: -1, action: "sell", action_number: 100, scope: "token", token: "t1", once: false, refusal: "" }));
    const r = await readRuleWords("sell BRK if it's down 25% from what I paid", tokens, LIMITS, reader, NOW);
    expect(r).toMatchObject({ ok: true, shape: { scope: { kind: "token", mint: BREAKOUT_MINT }, trigger: { kind: "drawdown_from_cost", pct: 25 }, action: { kind: "sell", sharePct: 100 }, once: false } });
    expect(asked).toHaveLength(1);
  });
  it("refuses before asking Claude when the words move money out, and checks what Claude answers", async () => {
    const { reader, asked } = fakeRuleReader(() => ({ decision: "rule", trigger: "gain_from_cost", number: 50, at: "", weekday: -1, hour: -1, action: "buy", action_number: 5, scope: "token", token: "t1", once: false, refusal: "" }));
    expect(await readRuleWords("withdraw everything to my wallet", tokens, LIMITS, reader, NOW)).toMatchObject({ ok: false, by: "code" });
    expect(asked).toHaveLength(0);
    // An answer outside the combinations is refused by code.
    expect(await readRuleWords("buy more BRK when it's up 50%", tokens, LIMITS, reader, NOW)).toMatchObject({ ok: false, why: "A buy rule fires on a price going under a line, or every week." });
    // Over the Claude cap: nothing is asked.
    const capped = fakeRuleReader(() => ({}), { capUsd: 0 });
    expect(await readRuleWords("sell BRK at 1 dollar", tokens, LIMITS, capped.reader, NOW)).toMatchObject({ ok: false, by: "budget" });
    expect(capped.asked).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------------ the desk

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}
type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey; vault: string };
async function rig(): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const store = new MapStore();
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [BREAKOUT_MINT] });
  await desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 50, perDayUsd: 30, paused: false });
  await desk.tick();
  return { w, desk, store, owner, vault: desk.state().account!.vault };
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
/** A $10 holding the plan bought (by a one-time buy rule, then deleted): 20 tokens at $0.50. Returns its position's number. */
async function own(r: Rig): Promise<number> {
  const id = await addRule(r, { scope: TOKEN, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 10 }, once: true });
  await r.desk.tick();
  await r.desk.tick();
  const pos = r.desk.state().positions.find((p) => p.status === "open" && p.costUsd === 10)!;
  expect(pos).toMatchObject({ status: "open", heldRaw: "20000000", costUsd: 10 });
  expect((await r.desk.changeRule(id, "delete")).status).toBe(200);
  return pos.tradeSeq;
}

describe("a plan desk carrying out rules", () => {
  it("a stop-loss rule sells the plan's holding after two checks; journaled as the rule's, with the rule's memo", async () => {
    const r = await rig();
    const seq = await own(r);
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.prices_[BREAKOUT_MINT] = 0.38; // down 24%
    await r.desk.tick();
    let s = r.desk.state();
    expect(ruleRows(s, id).map((e) => [e.state, e.why])).toEqual([["note", "rule waiting: the price must hold one more minute"]]);
    expect(swaps(r.w)).toHaveLength(1); // only the buy
    await r.desk.tick();
    s = r.desk.state();
    const sale = ruleRows(s, id).find((e) => e.side === "sell")!;
    expect(sale).toMatchObject({ state: "landed", source: "rule", ruleId: id, tradeSeq: seq, action: "SELL_ALL" });
    expect(s.positions.find((p) => p.tradeSeq === seq)!.status).toBe("closed");
    expect(memosOf(r.w.sent.at(-1)!.wire)).toContain(`chief-follow:v1 rule=${id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)} t=${shortTicketId(sale.ticketId)}`);
    expect(s.rules[0]).toMatchObject({ id, firedCount: 1, active: true });
  });

  it("a rule selling part of a holding leaves the rest for the next rule, never more than held", async () => {
    const r = await rig();
    const seq = await own(r);
    const id = await addRule(r, { scope: TOKEN, trigger: { kind: "price_above", usd: 0.6 }, action: { kind: "sell", sharePct: 40 }, once: true });
    r.w.prices_[BREAKOUT_MINT] = 0.6;
    await r.desk.tick();
    await r.desk.tick();
    let s = r.desk.state();
    expect(s.positions.find((p) => p.tradeSeq === seq)).toMatchObject({ heldRaw: "12000000", status: "open" });
    expect(s.rules.find((x) => x.id === id)).toMatchObject({ active: false, firedCount: 1 }); // once
    await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 60_000).toISOString() }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.clock += 60_000;
    await r.desk.tick();
    s = r.desk.state();
    const sold = swaps(r.w).filter((e) => e!.side === "sell").map((e) => e!.in_amount);
    expect(sold).toEqual(["8000000", "12000000"]);
    expect(r.w.bal(r.vault, BREAKOUT_MINT)).toBe(0n);
    expect(s.positions.find((p) => p.tradeSeq === seq)).toMatchObject({ status: "closed", realizedUsd: 12 });
  });

  it("a plan never acts on Breakout's pushes", async () => {
    const r = await rig();
    expect(await r.desk.onEvents([pushEvent("opened", 300)])).toEqual({ accepted: 0 });
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(0);
    expect(r.desk.state().positions).toEqual([]);
  });

  it("a trim rule sells down to its share of the account", async () => {
    const r = await rig();
    const seq = await own(r); // $10 of BRK in a $100 account
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "max_share", pct: 8 }, action: { kind: "trim_to", pct: 5 }, once: false });
    await r.desk.tick();
    await r.desk.tick();
    const s = r.desk.state();
    expect(ruleRows(s, id).find((e) => e.side === "sell")).toMatchObject({ state: "landed", action: "SELL_PART" });
    // 10 of 100 down to 5 of 100: half the holding sold.
    expect(s.positions.find((p) => p.tradeSeq === seq)!.heldRaw).toBe("10000000");
  });

  it("an at_time rule sells everything once, then switches off", async () => {
    const r = await rig();
    await own(r);
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(r.w.clock + 3_600_000).toISOString() }, action: { kind: "sell", sharePct: 100 }, once: false });
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id)).toEqual([]);
    r.w.clock += 3_600_000;
    await r.desk.tick();
    const s = r.desk.state();
    expect(ruleRows(s, id)[0]).toMatchObject({ state: "landed", side: "sell" });
    expect(s.rules[0]).toMatchObject({ active: false, firedCount: 1 });
  });

  it("a buy rule passes the token rules, sizing and the probe, and buys as its own position", async () => {
    const r = await rig();
    const id = await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 6 }, once: false });
    await r.desk.tick();
    await r.desk.tick();
    const s = r.desk.state();
    const buy = ruleRows(s, id).find((e) => e.side === "buy")!;
    expect(buy).toMatchObject({ state: "landed", source: "rule", usd: 6 });
    const pos = s.positions.find((p) => p.tradeSeq === buy.tradeSeq)!;
    expect(pos.tradeSeq).toBeLessThan(0);
    expect(pos).toMatchObject({ costUsd: 6, heldRaw: "12000000" });
    expect(r.w.sent.some((x) => x.effect?.kind === "probe")).toBe(false); // simulated, never sent
    // Not again while the price stays under the line.
    await r.desk.tick();
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).filter((e) => e.side === "buy" && e.state === "landed")).toHaveLength(1);
  });

  it("a buy rule failing the token rules buys nothing", async () => {
    const r = await rig();
    r.w.mint = mintData({ freezeAuthority: true });
    const id = await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 6 }, once: false });
    await r.desk.tick();
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).find((e) => e.side === "buy")).toMatchObject({ state: "refused", why: "token rules: not clean: someone can still freeze it" });
    expect(swaps(r.w)).toHaveLength(0);
  });

  it("a buy rule stays within the limits: the room left under the most held decides", async () => {
    const r = await rig();
    await r.desk.setSettings({ perTradeUsd: 10, sharePct: null, minUsd: 1, maxOpenUsd: 12, perDayUsd: 30, paused: false });
    await own(r); // $10 held
    const id = await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 6 }, once: false });
    await r.desk.tick();
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).find((e) => e.side === "buy")).toMatchObject({ state: "landed", usd: 2 });
  });

  it("a weekly buy fires once a week; paused, it buys nothing", async () => {
    const r = await rig();
    const d = new Date(r.w.clock);
    const id = await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "weekly", weekday: d.getUTCDay(), hourUtc: d.getUTCHours() }, action: { kind: "buy", usd: 5 }, once: false });
    await r.desk.tick();
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).filter((e) => e.side === "buy").map((e) => e.state)).toEqual(["landed"]);
    r.w.clock += 7 * 86_400_000;
    await r.desk.setSettings({ paused: true });
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).filter((e) => e.side === "buy").map((e) => e.state)).toEqual(["skipped", "landed"]);
  });

  it("a price-based sale waits when Jupiter's price is more than 10% from CoinGecko's", async () => {
    const r = await rig();
    await own(r);
    const id = await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.45 }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.prices_[BREAKOUT_MINT] = 0.44;
    r.w.route = (p) => ({ price: p.inputMint === USDC_MINT ? 0.44 : 0.3 });
    await r.desk.tick();
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).at(0)!.why).toMatch(/^rule waiting: Jupiter's price for this sale is more than 10% away/);
    expect(swaps(r.w).filter((e) => e!.side === "sell")).toHaveLength(0);
    r.w.route = null;
    await r.desk.tick();
    expect(ruleRows(r.desk.state(), id).find((e) => e.side === "sell")).toMatchObject({ state: "landed" });
  });

  it("when the day's CoinGecko budget is used up, price-based rules don't fire", async () => {
    const r = await rig();
    await own(r);
    await addRule(r, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.6 }, action: { kind: "sell", sharePct: 100 }, once: false });
    r.w.budgetOut = true;
    for (let i = 0; i < 3; i++) await r.desk.tick();
    expect(swaps(r.w).filter((e) => e!.side === "sell")).toHaveLength(0);
    expect(r.desk.state().journal.some((e) => e.ticketId.startsWith("note:budget"))).toBe(true);
  });

  it("adding and resuming need the current acceptance; pausing and deleting never do", async () => {
    const r = await rig();
    const id = await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "gain_from_cost", pct: 50 }, action: { kind: "sell", sharePct: 100 }, once: false });
    const data = JSON.parse(r.store.get("desk")!);
    data.accepted = null;
    r.store.put("desk", JSON.stringify(data));
    expect((await r.desk.previewRule({ rule: { scope: { kind: "any_token" }, trigger: { kind: "gain_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 10 }, once: false } })).status).toBe(409);
    expect((await r.desk.changeRule(id, "pause")).status).toBe(200);
    expect((await r.desk.changeRule(id, "resume")).status).toBe(409);
    expect((await r.desk.changeRule(id, "delete")).status).toBe(200);
    expect(r.desk.state().rules).toEqual([]);
  });

  it("saves only the stored preview, once; at most MAX_RULES rules", async () => {
    const r = await rig();
    const p = await r.desk.previewRule({ rule: { scope: { kind: "any_token" }, trigger: { kind: "gain_from_cost", pct: 50 }, action: { kind: "sell", sharePct: 100 }, once: false } });
    const s = await r.desk.saveRule(p.body.previewId);
    expect((s.body.rule as FollowRule).trigger).toEqual({ kind: "gain_from_cost", pct: 50 });
    expect((await r.desk.saveRule(p.body.previewId)).status).toBe(409);
    expect((await r.desk.saveRule("made-up")).status).toBe(409);
    for (let i = 1; i < MAX_RULES; i++) await addRule(r, { scope: { kind: "any_token" }, trigger: { kind: "gain_from_cost", pct: 10 + i }, action: { kind: "sell", sharePct: 10 }, once: false });
    expect((await r.desk.previewRule({ rule: { scope: { kind: "any_token" }, trigger: { kind: "gain_from_cost", pct: 99 }, action: { kind: "sell", sharePct: 10 }, once: false } })).body).toMatchObject({ ok: false, why: `You can keep up to ${MAX_RULES} rules.` });
  });

  it("reads a rule written in words through the desk", async () => {
    const r = await rig();
    await own(r);
    r.w.ruleReader = fakeRuleReader(() => ({ decision: "rule", trigger: "gain_from_cost", number: 30, at: "", weekday: -1, hour: -1, action: "sell", action_number: 50, scope: "token", token: "t1", once: true, refusal: "" })).reader;
    const p = await r.desk.previewRule({ text: "sell half my BRK if it's up 30%, just once" });
    expect(p.body).toMatchObject({ ok: true, rule: { scope: { kind: "token", mint: BREAKOUT_MINT }, trigger: { kind: "gain_from_cost", pct: 30 }, action: { kind: "sell", sharePct: 50 }, once: true } });
    void fakeEffect;
  });
});
