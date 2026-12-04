// "Your rules" through the real Worker (FollowDesk in workerd, the stand-in chain, the fake world): the routes, owner
// only and allowlisted; a form's rule and the owner's words (Claude in the fake world) previewed; only the stored
// preview saved, whatever else the request carries; pausing and deleting outside the gate, adding and resuming inside
// it; and a rule selling part of a Breakout copy before Breakout's exit, which then sells only the rest.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type FollowRule, type FollowState } from "../../src/core/follow/contract";
import { fakeEffect } from "../../src/core/follow/fakeChain";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, newPushKey, pushBody, pushEvent, type FollowWorld, type PushKey } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { compliantClaude, jupiterRoute, World, type ClaudeRequest } from "./support/world";

let chief: Chief;
let fw: FollowWorld;
let pushKey: PushKey;
const world = new World();
const owners: TestKey[] = [];
let outsider: TestKey;
const POOL = addr("pool:BRK-rules");
const price = { usd: BREAKOUT_PRICE };
let ruleAnswer: Record<string, unknown> = {};
const ruleReads: ClaudeRequest[] = [];

beforeAll(async () => {
  for (let i = 0; i < 2; i++) owners.push(await newKey());
  outsider = await newKey();
  pushKey = await newPushKey();
  const ck = await newChiefKey();
  fw = installFollowWorld(world, ck.address);
  fw.mint[BREAKOUT_MINT] = mintData();
  world.addMarket({ mint: BREAKOUT_MINT, symbol: "BRK", priceUsd: BREAKOUT_PRICE, reserveUsd: 2_000_000, topPool: POOL });
  world.addPool({ pool: POOL, reserveUsd: 2_000_000 });
  world.addInfo({ mint: BREAKOUT_MINT, holders: 50_000, top10Pct: 20 });
  world.overrides.push(({ service, url }) => {
    if (service !== "jupiter") return undefined;
    return (async () => {
      const q = url.searchParams;
      const input = q.get("inputMint")!;
      const amount = BigInt(q.get("amount")!);
      const p = world.markets.get(BREAKOUT_MINT)!.priceUsd!;
      const out = input === USDC_MINT ? BigInt(Math.floor(Number(amount) / p)) : BigInt(Math.floor(Number(amount) * p));
      const { answer } = await jupiterRoute(q.get("taker")!, input, q.get("outputMint")!, amount, out);
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    })();
  });
  // Claude: the rule reader gets the answer the test sets; everything else (the agent's runs) the usual answers.
  const usual = compliantClaude();
  world.claude = (req, n) => {
    if (typeof req.system === "string" && req.system.startsWith("You turn one rule")) {
      ruleReads.push(req);
      return { content: [{ type: "text", text: JSON.stringify(ruleAnswer) }], stop_reason: "end_turn" };
    }
    return usual(req, n);
  };
  chief = await startChief(world, {
    secrets: { FOLLOW_WALLETS: owners.map((o) => o.address).join(","), FOLLOW_PUSH_KEY_ID: pushKey.keyId, FOLLOW_PUSH_PUBKEY: pushKey.pubkey, FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1" },
  });
});
afterAll(() => chief?.close());

type Progress = { setupId: string; done: number[]; next: { index: number; transaction: string } | null };
const stateOf = async (cookie: string) => (await chief.call<FollowState>("/api/follow/state", { cookie })).body;
async function pass(key: TestKey) {
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  await (ns.get(ns.idFromName(`follow-${key.address}`)) as unknown as { tick(): Promise<unknown> }).tick();
}
async function waitFor(cookie: string, pred: (s: FollowState) => boolean, timeoutMs = 45_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = await stateOf(cookie);
    if (pred(s)) return s;
    if (Date.now() > until) throw new Error(`never got there: ${JSON.stringify(s.journal.slice(0, 6).map((e) => [e.ticketId, e.state, e.why]))}`);
    await sleep(300);
  }
}
async function setUp(key: TestKey) {
  const { cookie } = await chief.signIn(key);
  expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
  let p = (await chief.post<Progress>("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie)).body;
  while (p.next) p = (await chief.post<Progress>("/api/follow/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, key) }, cookie)).body;
  await waitFor(cookie, (s) => s.status === "watching");
  return cookie;
}
async function sendPush(kind: Parameters<typeof pushEvent>[0], tradeSeq: number) {
  const body = pushBody([pushEvent(kind, tradeSeq)], pushKey.keyId);
  expect((await chief.call("/api/follow/events", { method: "POST", body, headers: { "x-chief-signature": await pushKey.sign(body) } })).status).toBe(200);
}

const SELL_PART = { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_above", usd: 0.6 }, action: { kind: "sell", sharePct: 40 }, once: true };

describe("your rules, through the Worker", () => {
  it("are the owner's only: a wallet off the allowlist gets 403 on every rule route, and no session gets 401", async () => {
    const { cookie } = await chief.signIn(outsider);
    for (const path of ["/api/follow/rules/preview", "/api/follow/rules", "/api/follow/rules/abc/pause", "/api/follow/rules/abc/resume", "/api/follow/rules/abc/delete"]) {
      expect((await chief.post(path, { rule: SELL_PART, previewId: "x" }, cookie)).status, path).toBe(403);
      expect((await chief.post(path, {}, null)).status, path).toBe(401);
    }
  });

  it("previews a form's rule and the owner's words, and saves only the stored preview", async () => {
    const cookie = await setUp(owners[0]);
    // A form's rule, checked by the desk (a bad combination is refused in plain words).
    const bad = await chief.post<{ ok: boolean; why: string }>("/api/follow/rules/preview", { rule: { ...SELL_PART, scope: { kind: "any_token" } } }, cookie);
    expect(bad.body).toEqual({ ok: false, why: "A price rule names one token." });
    const form = await chief.post<{ ok: boolean; previewId: string; understood: string; rule: FollowRule }>("/api/follow/rules/preview", { rule: SELL_PART }, cookie);
    expect(form.body.ok).toBe(true);
    expect(form.body.understood).toMatch(/^When BRK's price is at or over \$0\.600 \(it must hold for 2 one-minute checks in a row\), Chief will sell 40% of BRK\. Then the rule switches itself off\./);
    // Saving carries a forged rule along: it is ignored; the stored preview is what is saved.
    const forged = { ...SELL_PART, action: { kind: "buy", usd: 10_000 }, trigger: { kind: "price_below", usd: 99 } };
    const saved = await chief.post<{ rule: FollowRule }>("/api/follow/rules", { previewId: form.body.previewId, rule: forged }, cookie);
    expect(saved.status).toBe(200);
    expect(saved.body.rule).toMatchObject({ trigger: SELL_PART.trigger, action: SELL_PART.action, active: true, once: true });
    expect((await chief.post("/api/follow/rules", { previewId: form.body.previewId }, cookie)).status).toBe(409);
    // The owner's words, read by Claude (the fake world's), the shape checked by code.
    ruleAnswer = { decision: "rule", trigger: "drawdown_from_cost", number: 30, at: "", weekday: -1, hour: -1, action: "sell", action_number: 100, scope: "any_token", token: "", once: false, refusal: "" };
    const words = await chief.post<{ ok: boolean; rule: FollowRule }>("/api/follow/rules/preview", { text: "sell anything that's down 30% from what I paid" }, cookie);
    expect(words.body).toMatchObject({ ok: true, rule: { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 30 }, action: { kind: "sell", sharePct: 100 } } });
    expect(ruleReads).toHaveLength(1);
    expect((await stateOf(cookie)).rules.map((r) => r.id)).toEqual([saved.body.rule.id]);
  });

  it("pause and delete never wait for the warning; adding and resuming do", async () => {
    const cookie = await chief.signIn(owners[0]).then((x) => x.cookie);
    const p = await chief.post<{ previewId: string }>("/api/follow/rules/preview", { rule: { ...SELL_PART, once: false, action: { kind: "sell", sharePct: 10 } } }, cookie);
    const saved = await chief.post<{ rule: FollowRule }>("/api/follow/rules", { previewId: p.body.previewId }, cookie);
    const id = saved.body.rule.id;
    const name = `follow-${owners[0].address}`;
    await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
    const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name });
    const desk = JSON.parse((await st.exec<{ v: string }>("SELECT v FROM kv WHERE k = 'desk'"))[0].v);
    desk.accepted = { at: desk.accepted.at, version: ACCEPT_VERSION - 1 };
    await st.exec("UPDATE kv SET v = ? WHERE k = 'desk'", JSON.stringify(desk));
    await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
    expect((await chief.post(`/api/follow/rules/${id}/pause`, {}, cookie)).status).toBe(200);
    expect((await chief.post(`/api/follow/rules/${id}/resume`, {}, cookie)).status).toBe(409);
    expect((await chief.post("/api/follow/rules/preview", { rule: SELL_PART }, cookie)).status).toBe(409);
    expect((await chief.post(`/api/follow/rules/${id}/delete`, {}, cookie)).status).toBe(200);
    expect((await stateOf(cookie)).rules.some((r) => r.id === id)).toBe(false);
  });

  it("a rule sells part of a Breakout copy; Breakout's exit then sells only the rest; each sale journaled by its source", async () => {
    const key = owners[1];
    const cookie = await setUp(key);
    const p = await chief.post<{ previewId: string }>("/api/follow/rules/preview", { rule: SELL_PART }, cookie);
    const id = (await chief.post<{ rule: FollowRule }>("/api/follow/rules", { previewId: p.body.previewId }, cookie)).body.rule.id;
    await sendPush("opened", 1300);
    let s = await waitFor(cookie, (x) => x.positions.some((q) => q.tradeSeq === 1300 && q.status === "open"));
    const held = BigInt(s.positions.find((q) => q.tradeSeq === 1300)!.heldRaw);
    world.markets.get(BREAKOUT_MINT)!.priceUsd = 0.62;
    try {
      await chief.purgeCache();
      await pass(key);
      s = await stateOf(cookie);
      expect(s.journal.find((e) => e.ruleId === id)).toMatchObject({ state: "note", why: "rule waiting: the price must hold one more minute", source: "rule" });
      await pass(key);
      s = await waitFor(cookie, (x) => x.journal.some((e) => e.ruleId === id && e.side === "sell" && e.state === "landed"));
      expect(BigInt(s.positions.find((q) => q.tradeSeq === 1300)!.heldRaw)).toBe(held - (held * 4000n) / 10_000n);
      expect(s.rules.find((r) => r.id === id)).toMatchObject({ active: false, firedCount: 1 });
      await sendPush("closed", 1300);
      s = await waitFor(cookie, (x) => x.journal.some((e) => e.ticketId.startsWith("tk:1300:closed") && e.state === "landed"));
    } finally {
      world.markets.get(BREAKOUT_MINT)!.priceUsd = BREAKOUT_PRICE;
    }
    const vault = s.account!.vault;
    const sales = world.sent.map((x) => fakeEffect(x.wire)).filter((e) => e?.kind === "swap" && e.vault === vault && e.side === "sell").map((e) => BigInt(e!.in_amount));
    expect(sales).toEqual([(held * 4000n) / 10_000n, held - (held * 4000n) / 10_000n]);
    const ruleSale = s.journal.find((e) => e.ruleId === id && e.side === "sell" && e.state === "landed")!;
    const exit = s.journal.find((e) => e.ticketId.startsWith("tk:1300:closed") && e.state === "landed")!;
    expect(ruleSale).toMatchObject({ source: "rule", tradeSeq: 1300 });
    expect(exit.source).toBeUndefined();
    expect(s.positions.find((q) => q.tradeSeq === 1300)).toMatchObject({ status: "closed" });
    void price;
  });
});
