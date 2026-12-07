// "Set your plan" through the real Worker (FollowDesk in workerd as a `plan-<owner>` desk, the stand-in chain, the
// fake world): any signed-in wallet can set up and run a plan while getting nothing from the Breakout routes; the plan's
// rules (moved here from Breakout: a Breakout desk has none); the plan's own trading key, which never appears in any
// answer, outbound request, stored row or log line; two owners' plans apart; and one shared price watcher making one
// CoinGecko call a minute for many desks.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendFileSync } from "node:fs";
import { getBase58Decoder, getBase64Decoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, type FollowRule, type PlanState } from "../../src/core/follow/contract";
import { fakeAddress, fakeEffect } from "../../src/core/follow/fakeChain";
import { FLAG_HALTED, HELIUS_OUT_WORDS, PLAN_CHECKS_HELIUS_OUT, PLAN_CHECKS_NETWORK_FULL, PLAN_CHECKS_PER_NETWORK_DAY } from "../../src/core/follow/desk";
import { wrapKeyFrom, type WrappedKey } from "../../src/core/follow/planKey";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, OTHER_MINT, installFollowWorld, mintData, newChiefKey, testWrapSecret, type FollowWorld } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { compliantClaude, jupiterRoute, World, type ClaudeRequest } from "./support/world";

let chief: Chief;
let fw: FollowWorld;
const world = new World();
let breakoutOwner: TestKey;
const planners: TestKey[] = [];
const WRAP = testWrapSecret();
const POOL = addr("pool:BRK-plan");
let ruleAnswer: Record<string, unknown> = {};
const ruleReads: ClaudeRequest[] = [];
/** Every answer the Worker gave in this file, to look for the keys in. */
const seen: string[] = [];

beforeAll(async () => {
  breakoutOwner = await newKey();
  for (let i = 0; i < 3; i++) planners.push(await newKey());
  const ck = await newChiefKey();
  fw = installFollowWorld(world, ck.address);
  fw.mint[BREAKOUT_MINT] = mintData();
  fw.mint[OTHER_MINT] = mintData();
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
  const usual = compliantClaude();
  world.claude = (req, n) => {
    if (typeof req.system === "string" && req.system.startsWith("You turn one rule")) {
      ruleReads.push(req);
      return { content: [{ type: "text", text: JSON.stringify(ruleAnswer) }], stop_reason: "end_turn" };
    }
    return usual(req, n);
  };
  chief = await startChief(world, {
    secrets: { FOLLOW_WALLETS: breakoutOwner.address, FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", PLAN_KEY_WRAP: WRAP, PLAN_OPEN: "1" },
  });
});
afterAll(() => chief?.close());

async function post<T = Record<string, unknown>>(path: string, body: unknown, cookie: string | null) {
  const r = await chief.post<T>(path, body, cookie);
  seen.push(JSON.stringify(r.body));
  return r;
}
async function get<T = Record<string, unknown>>(path: string, cookie: string | null) {
  const r = await chief.call<T>(path, { cookie: cookie ?? undefined });
  seen.push(JSON.stringify(r.body));
  return r;
}
type Progress = { setupId: string; done: number[]; next: { index: number; transaction: string } | null };
const planOf = async (cookie: string) => (await get<PlanState>("/api/plan/state", cookie)).body;
const deskName = (key: TestKey) => `plan-${key.address}`;
async function pass(key: TestKey, sameMinute = false) {
  // Each pass stands for a new minute: the shared price watcher reads afresh (a reading counts once, desk.ts).
  if (!sameMinute) await (await chief.priceWatch()).age(60_000);
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  await (ns.get(ns.idFromName(deskName(key))) as unknown as { tick(): Promise<unknown> }).tick();
}
async function waitFor(cookie: string, pred: (s: PlanState) => boolean, timeoutMs = 45_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = await planOf(cookie);
    if (pred(s)) return s;
    if (Date.now() > until) throw new Error(`never got there: ${JSON.stringify([s.status, s.problem, s.journal.slice(0, 6).map((e) => [e.ticketId, e.state, e.why])])}`);
    await sleep(300);
  }
}
async function setUpPlan(key: TestKey, buyMints = [BREAKOUT_MINT]) {
  const { cookie } = await chief.signIn(key);
  expect((await post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
  const first = await post<Progress>("/api/plan/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints }, cookie);
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  let p = first.body;
  while (p.next) p = (await post<Progress>("/api/plan/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, key) }, cookie)).body;
  expect((await post("/api/plan/settings", { settings: { perTradeUsd: 10, maxOpenUsd: 50, perDayUsd: 30, minUsd: 1 } }, cookie)).status).toBe(200);
  await pass(key); // the pass that reads the trading key's gas
  await waitFor(cookie, (s) => s.status === "running" && !!s.trader && BigInt(s.trader.solLamports) > 0n);
  return cookie;
}
async function addRule(cookie: string, rule: unknown) {
  const p = await post<{ ok: boolean; previewId: string; why?: string }>("/api/plan/rules/preview", { rule }, cookie);
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  const s = await post<{ rule: FollowRule }>("/api/plan/rules", { previewId: p.body.previewId }, cookie);
  expect(s.status).toBe(200);
  return s.body.rule.id;
}
const BUY_BRK = { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 10 }, once: true };
const SELL_PART = { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_above", usd: 0.6 }, action: { kind: "sell", sharePct: 40 }, once: true };
const payerOf = (wire: string) => getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes).staticAccounts[0] as string;
async function storedRows(name: string) {
  const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name });
  return st.exec<{ k: string; v: string }>("SELECT k, v FROM kv");
}

describe("plans, through the Worker", () => {
  it("every plan route needs a session; the Breakout routes stay allowlisted and carry no rules", async () => {
    for (const path of ["/api/plan/accept", "/api/plan/settings", "/api/plan/setup", "/api/plan/setup/step", "/api/plan/owner", "/api/plan/owner/submit", "/api/plan/rules/preview", "/api/plan/rules", "/api/plan/rules/abc/pause"]) expect((await post(path, {}, null)).status, path).toBe(401);
    expect((await get("/api/plan/state", null)).status).toBe(401);
    // The allowlisted Breakout owner: the old rule routes are gone.
    const { cookie } = await chief.signIn(breakoutOwner);
    expect((await post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
    for (const path of ["/api/follow/rules/preview", "/api/follow/rules", "/api/follow/rules/abc/pause", "/api/follow/rules/abc/delete"]) expect((await post(path, { rule: SELL_PART, previewId: "x" }, cookie)).status, path).toBe(404);
    expect((await get<{ rules: unknown[] }>("/api/follow/state", cookie)).body.rules).toEqual([]);
  });

  it("a wallet off the Breakout allowlist sets up and runs a plan, and gets nothing from /api/follow", async () => {
    const key = planners[0];
    const before = await chief.signIn(key);
    const fresh = await planOf(before.cookie);
    expect(fresh).toMatchObject({ open: true, status: "not_set_up", problem: null, account: null, trader: null });
    // A token outside the plan's list can't be bought; the cap and token list are checked on the server.
    expect((await post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, before.cookie)).status).toBe(200);
    expect((await post("/api/plan/setup", { depositUsd: 101, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [BREAKOUT_MINT] }, before.cookie)).status).toBe(400);
    expect((await post("/api/plan/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: [] }, before.cookie)).status).toBe(400);
    const cookie = await setUpPlan(key);
    let s = await planOf(cookie);
    expect(s.account).toMatchObject({ feature: "plan", buyMints: [BREAKOUT_MINT] });
    expect(s.account!.chiefKey).toBe(s.trader!.address);
    expect(BigInt(s.trader!.solLamports)).toBe(PLAN_GAS_LAMPORTS);
    // It runs: a buy rule buys from the plan's own account, paid by the plan's own key.
    const id = await addRule(cookie, BUY_BRK);
    await chief.purgeCache();
    await pass(key);
    await pass(key);
    s = await waitFor(cookie, (x) => x.journal.some((e) => e.ruleId === id && e.side === "buy" && e.state === "landed"));
    const swap = world.sent.find((x) => fakeEffect(x.wire)?.kind === "swap" && fakeEffect(x.wire)!.vault === s.account!.vault)!;
    expect(payerOf(swap.wire)).toBe(s.trader!.address);
    // A rule for a token the plan doesn't list is refused at preview.
    const other = await post<{ ok: boolean; why: string }>("/api/plan/rules/preview", { rule: { ...BUY_BRK, scope: { kind: "token", mint: OTHER_MINT, symbol: "OTH" } } }, cookie);
    expect(other.body.ok).toBe(false);
    expect(other.body.why).toMatch(/only buy the tokens it lists/);
    // Nothing from the Breakout routes.
    expect((await get("/api/follow/state", cookie)).body).toEqual({ allowed: false });
    for (const path of ["/api/follow/accept", "/api/follow/setup", "/api/follow/owner"]) expect((await post(path, {}, cookie)).status, path).toBe(403);
  });

  it("rules: a form's rule and the owner's words previewed, only the stored preview saved; pause and delete outside the gate", async () => {
    const key = planners[0];
    const { cookie } = await chief.signIn(key);
    const bad = await post<{ ok: boolean; why: string }>("/api/plan/rules/preview", { rule: { ...SELL_PART, scope: { kind: "any_token" } } }, cookie);
    expect(bad.body).toEqual({ ok: false, why: "A price rule names one token." });
    const form = await post<{ ok: boolean; previewId: string; understood: string }>("/api/plan/rules/preview", { rule: SELL_PART }, cookie);
    expect(form.body.ok).toBe(true);
    const forged = { ...SELL_PART, action: { kind: "buy", usd: 10_000 }, trigger: { kind: "price_below", usd: 99 } };
    const saved = await post<{ rule: FollowRule }>("/api/plan/rules", { previewId: form.body.previewId, rule: forged }, cookie);
    expect(saved.body.rule).toMatchObject({ trigger: SELL_PART.trigger, action: SELL_PART.action, active: true, once: true });
    expect((await post("/api/plan/rules", { previewId: form.body.previewId }, cookie)).status).toBe(409);
    ruleAnswer = { decision: "rule", trigger: "drawdown_from_cost", number: 30, at: "", weekday: -1, hour: -1, action: "sell", action_number: 100, scope: "any_token", token: "", once: false, refusal: "" };
    const words = await post<{ ok: boolean; rule: FollowRule }>("/api/plan/rules/preview", { text: "sell anything that's down 30% from what I paid" }, cookie);
    expect(words.body).toMatchObject({ ok: true, rule: { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 30 }, action: { kind: "sell", sharePct: 100 } } });
    expect(ruleReads).toHaveLength(1);
    // Claude was given the plan's listed token, named and marked buyable (a new plan holding only USDC can still buy it in words).
    const asked = JSON.stringify(ruleReads[0].messages);
    expect(asked).toContain(BREAKOUT_MINT);
    expect(asked).toMatch(/\\"buyable\\":true/);
    // The warning changes: pause and delete still work; resume and adding wait for it.
    const name = deskName(key);
    await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
    const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name });
    const desk = JSON.parse((await st.exec<{ v: string }>("SELECT v FROM kv WHERE k = 'desk'"))[0].v);
    const accepted = desk.accepted;
    desk.accepted = { at: accepted.at, version: PLAN_ACCEPT_VERSION - 1 };
    await st.exec("UPDATE kv SET v = ? WHERE k = 'desk'", JSON.stringify(desk));
    await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
    const id = saved.body.rule.id;
    expect((await post(`/api/plan/rules/${id}/pause`, {}, cookie)).status).toBe(200);
    expect((await post(`/api/plan/rules/${id}/resume`, {}, cookie)).status).toBe(409);
    expect((await post("/api/plan/rules/preview", { rule: SELL_PART }, cookie)).status).toBe(409);
    expect((await post(`/api/plan/rules/${id}/delete`, {}, cookie)).status).toBe(200);
    expect((await post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
  });

  it("a rule sells part of the plan's holding, then a second sells only the rest; gas tops up through the owner's action", async () => {
    const key = planners[0];
    const { cookie } = await chief.signIn(key);
    let s = await planOf(cookie);
    const held = BigInt(s.positions.find((q) => q.status === "open")!.heldRaw);
    const id = await addRule(cookie, SELL_PART);
    world.markets.get(BREAKOUT_MINT)!.priceUsd = 0.62;
    try {
      await chief.purgeCache();
      await pass(key);
      expect((await planOf(cookie)).journal.find((e) => e.ruleId === id)).toMatchObject({ state: "note", why: "rule waiting: the price must hold one more minute" });
      await pass(key);
      s = await waitFor(cookie, (x) => x.journal.some((e) => e.ruleId === id && e.side === "sell" && e.state === "landed"));
      expect(BigInt(s.positions.find((q) => q.status === "open")!.heldRaw)).toBe(held - (held * 4000n) / 10_000n);
    } finally {
      world.markets.get(BREAKOUT_MINT)!.priceUsd = BREAKOUT_PRICE;
      await chief.purgeCache();
    }
    // Gas: the owner sends SOL to the plan's trading key.
    const g = await post<{ actionId: string; transaction: string }>("/api/plan/owner", { kind: "gas", amountRaw: "30000000" }, cookie);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const done = await post("/api/plan/owner/submit", { actionId: g.body.actionId, signedTransaction: await signWire(g.body.transaction, key) }, cookie);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    s = await planOf(cookie);
    expect(BigInt(s.trader!.solLamports)).toBe(PLAN_GAS_LAMPORTS + 30_000_000n);
    // Withdraw is always there.
    expect((await post("/api/plan/owner", { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" }, cookie)).status).toBe(200);
  });

  it("two plan owners' keys and accounts never mix", async () => {
    const a = planners[0];
    const b = planners[1];
    const cb = await setUpPlan(b);
    const ca = (await chief.signIn(a)).cookie;
    const sa = await planOf(ca);
    const sb = await planOf(cb);
    expect(sb.trader!.address).not.toBe(sa.trader!.address);
    expect(sb.account!.vault).not.toBe(sa.account!.vault);
    expect(sb.account!.chiefKey).toBe(sb.trader!.address);
    await addRule(cb, BUY_BRK);
    await chief.purgeCache();
    await pass(b);
    await pass(b);
    await waitFor(cb, (x) => x.journal.some((e) => e.side === "buy" && e.state === "landed"));
    const byVault = new Map<string, Set<string>>();
    for (const x of world.sent) {
      const e = fakeEffect(x.wire);
      if (e?.kind !== "swap") continue;
      if (!byVault.has(e.vault)) byVault.set(e.vault, new Set());
      byVault.get(e.vault)!.add(payerOf(x.wire));
    }
    expect([...byVault.get(sa.account!.vault)!]).toEqual([sa.trader!.address]);
    expect([...byVault.get(sb.account!.vault)!]).toEqual([sb.trader!.address]);
    // A's stored key is bound to A: copied into B's desk it opens for nobody, and B's own plan keeps its own key.
    const aRows = await storedRows(deskName(a));
    const aKey = aRows.find((r) => r.k === "planKey")!.v;
    expect((JSON.parse(aKey) as WrappedKey).address).toBe(sa.trader!.address);
    const bRows = await storedRows(deskName(b));
    expect(bRows.find((r) => r.k === "planKey")!.v).not.toBe(aKey);
  });

  it("tokens/preview names each token and runs the buy token rules, counted against the Budget; needs a session", async () => {
    expect((await post("/api/plan/tokens/preview", { mints: [BREAKOUT_MINT] }, null)).status).toBe(401);
    const { cookie } = await chief.signIn(planners[2]);
    // Only after the plan's warning is accepted (checks cost outside reads).
    expect((await post("/api/plan/tokens/preview", { mints: [BREAKOUT_MINT] }, cookie)).status).toBe(409);
    expect((await post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
    const budget = await chief.budget();
    const spent = (await budget.usage()).coingecko_credits.spent;
    const checks = (await budget.usage()).plan_checks.spent;
    await chief.purgeCache();
    const from = world.mark();
    const r = await post<{ tokens: { mint: string; ok: boolean; symbol: string | null; why: string | null }[] }>("/api/plan/tokens/preview", { mints: [BREAKOUT_MINT, USDC_MINT, "nope"] }, cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.tokens.map((t) => [t.mint, t.ok, t.symbol])).toEqual([
      [BREAKOUT_MINT, true, "BRK"],
      [USDC_MINT, false, "USDC"],
      ["nope", false, null],
    ]);
    // Every CoinGecko call the check made is counted, the token info read included (one credit each here).
    const cgCalls = world.since(from, "coingecko").length;
    expect(cgCalls).toBeGreaterThanOrEqual(3);
    expect((await budget.usage()).coingecko_credits.spent - spent).toBe(cgCalls);
    expect((await budget.usage()).plan_checks.spent - checks).toBe(1); // one token really looked up
    // Nothing saved: this wallet still has no plan, no key.
    expect((await planOf(cookie)).trader).toBeNull();
    expect((await storedRows(deskName(planners[2]))).some((x) => x.k === "planKey")).toBe(false);
  });

  it("the plan keys never appear in any answer, outbound request, stored row or log line", async () => {
    const wrap = (await wrapKeyFrom(WRAP))!;
    const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    const forms: string[] = [WRAP];
    const rows: string[] = [];
    for (const key of planners.slice(0, 2)) {
      const all = await storedRows(deskName(key));
      const w = JSON.parse(all.find((r) => r.k === "planKey")!.v) as WrappedKey;
      const secret = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv), additionalData: new TextEncoder().encode(`plan-key:v1:${key.address}:${w.address}`) }, wrap, unb64(w.ct)));
      const seed = secret.slice(0, 32);
      forms.push(getBase58Decoder().decode(secret), getBase58Decoder().decode(seed), getBase64Decoder().decode(secret), getBase64Decoder().decode(seed), hex(secret), hex(seed), JSON.stringify([...seed]).slice(1, -1));
      for (const r of all) rows.push(`${r.k}=${r.v}`); // the stored key too, ciphertext included
    }
    const allForms = forms.concat(forms.map((f) => f.slice(0, 24)));
    const outbound = world.requests.map((r) => `${r.url} ${JSON.stringify(r.body ?? null)}`);
    const everything = [...seen, ...outbound, ...rows].join("\n");
    expect(seen.length).toBeGreaterThan(20);
    for (const f of allForms) expect(everything.includes(f), `a key leaked (form ${allForms.indexOf(f)})`).toBe(false);
    // For the log check outside this run: the forms go to a file only when asked (PLAN_LEAK_FILE), never by default.
    if (process.env.PLAN_LEAK_FILE) appendFileSync(process.env.PLAN_LEAK_FILE, allForms.join("\n") + "\n");
  });

  it("one shared price watcher: one CoinGecko call a minute for many desks, for the union of their tokens", async () => {
    const pw = await chief.priceWatch();
    // The shared watcher's own calls: CoinGecko's batched price path, no query, nothing but the desks' tokens. (The
    // wallets' agents and price watchers call the same path for their own holdings; those are not the desks'.)
    const watcherCalls = (from: number) =>
      world.since(from, "coingecko").filter((r) => {
        const u = new URL(r.url);
        const at = u.pathname.indexOf("/token_price/");
        return at >= 0 && !u.search && decodeURIComponent(u.pathname.slice(at + "/token_price/".length)).split(",").every((m) => m === BREAKOUT_MINT || m === OTHER_MINT);
      });
    const tokensOf = (url: string) => decodeURIComponent(new URL(url).pathname.split("/token_price/")[1]).split(",").sort();
    // 25 desks: one holds only OTHER_MINT, the others only BREAKOUT_MINT. No desk holds both, so a call with both is
    // the union over different desks.
    const desks = Array.from({ length: 25 }, (_, i) => ({ name: `plan-load-${i}`, mints: i === 0 ? [OTHER_MINT] : [BREAKOUT_MINT] }));
    const ask = () => Promise.all(desks.map((d) => pw.read(d.name, d.mints)));
    // Every desk asks once, so the watcher knows them all; the first of these polls (forget() makes it due), which
    // leaves the last poll fresh: until the minute below starts, nobody (its own alarm, a desk's own pass) can poll.
    await pw.forget();
    await ask();
    // A new minute, and the many desks ask at once. Whoever polls first in it (one of them, the watcher's alarm or a
    // desk's own pass), the poll is for every registered desk's tokens, and nothing polls again that minute.
    let from = world.mark();
    let before = (await pw.stats()).calls;
    await pw.age(60_000);
    const answers = await ask();
    // And the real desks ask too, within the same minute.
    for (const key of planners.slice(0, 2)) await pass(key, true);
    let calls = watcherCalls(from);
    expect(calls).toHaveLength(1);
    expect((await pw.stats()).calls - before).toBe(1);
    expect(tokensOf(calls[0].url)).toEqual([BREAKOUT_MINT, OTHER_MINT].sort());
    expect(answers.slice(1).every((a) => a.prices[BREAKOUT_MINT] === BREAKOUT_PRICE)).toBe(true);
    expect(answers[0].prices[BREAKOUT_MINT]).toBeUndefined(); // a desk is given only the tokens it asked for
    // A minute later: one more call for everyone, again for both.
    from = world.mark();
    before = (await pw.stats()).calls;
    await pw.age(60_000);
    const later = await ask();
    calls = watcherCalls(from);
    expect(calls).toHaveLength(1);
    expect((await pw.stats()).calls - before).toBe(1);
    expect(tokensOf(calls[0].url)).toEqual([BREAKOUT_MINT, OTHER_MINT].sort());
    expect(later.slice(1).every((a) => a.prices[BREAKOUT_MINT] === BREAKOUT_PRICE)).toBe(true);
    // As before this test: every load desk asks for BREAKOUT_MINT only (the tests after it poll for that).
    await pw.read(desks[0].name, [BREAKOUT_MINT]);
  });

  it("each price reading counts once (the real watcher's reading times); every desk RPC request and Jupiter call is counted as made", async () => {
    const key = planners[1];
    const { cookie } = await chief.signIn(key);
    const id = await addRule(cookie, { ...BUY_BRK, action: { kind: "buy", usd: 2 } });
    await pass(key); // a new minute: the first check of the price
    expect((await planOf(cookie)).journal.find((e) => e.ruleId === id)).toMatchObject({ state: "note", why: "rule waiting: the price must hold one more minute" });
    for (let i = 0; i < 3; i++) await pass(key, true); // the same reading handed out again: not another check
    expect((await planOf(cookie)).journal.some((e) => e.ruleId === id && e.side === "buy")).toBe(false);
    // The next minute's reading: the rule fires and buys. Everything the desk asks Solana and Jupiter is counted.
    const budget = await chief.budget();
    const u0 = await budget.usage();
    const from = world.mark();
    await pass(key);
    await waitFor(cookie, (x) => x.journal.some((e) => e.ruleId === id && e.side === "buy" && e.state === "landed"));
    const u1 = await budget.usage();
    const helius = world.since(from, "helius").length;
    const jupiter = world.since(from, "jupiter").length;
    expect(helius).toBeGreaterThan(0);
    expect(jupiter).toBeGreaterThan(0);
    // Every Helius request is counted once, in the desks' own allowance or (an agent's run meanwhile) the agents'.
    const desk = u1.helius_desk_credits.spent - u0.helius_desk_credits.spent;
    expect(desk).toBeGreaterThan(0);
    expect(desk + (u1.helius_credits.spent - u0.helius_credits.spent)).toBe(helius);
    expect(u1.jupiter_calls.spent - u0.jupiter_calls.spent).toBe(jupiter);
  });

  it("a plan's closed stop flag through the real routes: sales halted and said so; put back, signed, and the sale goes", async () => {
    const key = planners[1];
    const { cookie } = await chief.signIn(key);
    let s = await planOf(cookie);
    const vault = s.account!.vault;
    const held = s.positions.filter((p) => p.status === "open").length;
    expect(held).toBeGreaterThan(0);
    // A wallet's "close empty accounts" tool closes the empty stop flag (the fake chain's marker for it).
    const closed = await fakeAddress(`${s.account!.stopFlag}:closed`);
    world.setWallet(closed, [{ label: `${closed}:closed`, mint: USDC_MINT, amount: 1n, decimals: 6, owner: closed }]);
    // Any owner action reads the account again after it lands: a gas top-up here.
    const g = await post<{ actionId: string; transaction: string }>("/api/plan/owner", { kind: "gas", amountRaw: "1000000" }, cookie);
    expect((await post("/api/plan/owner/submit", { actionId: g.body.actionId, signedTransaction: await signWire(g.body.transaction, key) }, cookie)).status).toBe(200);
    s = await planOf(cookie);
    expect(s).toMatchObject({ status: "problem", problem: FLAG_HALTED });
    // A rule that sells fires: the sale waits, nothing is sent.
    const sells = () => world.sent.map((x) => fakeEffect(x.wire)).filter((e) => e?.kind === "swap" && e.vault === vault && e.side === "sell").length;
    const before = sells();
    const id = await addRule(cookie, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(Date.now() + 1_000).toISOString() }, action: { kind: "sell", sharePct: 100 }, once: true });
    await sleep(1_100);
    await pass(key);
    expect(sells()).toBe(before);
    // Put it back (the real route, owner-signed), and the sale goes.
    const f = await post<{ actionId: string; transaction: string }>("/api/plan/owner", { kind: "flag" }, cookie);
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    expect((await post("/api/plan/owner/submit", { actionId: f.body.actionId, signedTransaction: await signWire(f.body.transaction, key) }, cookie)).status).toBe(200);
    expect((await planOf(cookie)).status).toBe("running");
    await pass(key);
    s = await waitFor(cookie, (x) => x.journal.some((e) => e.ruleId === id && e.side === "sell" && e.state === "landed"));
    expect(sells()).toBeGreaterThan(before);
  });

  it("gas_back: the plan's trading key sends its SOL above the fee to the owner's wallet, and only there", async () => {
    const key = planners[1];
    const { cookie } = await chief.signIn(key);
    const trader = (await planOf(cookie)).trader!.address;
    const ownerBefore = world.wallets.get(key.address)?.lamports ?? 0;
    const traderBefore = world.wallets.get(trader)!.lamports;
    const r = await post<{ ok: boolean; lamports: string; signature: string }>("/api/plan/owner", { kind: "gas_back", to: planners[0].address }, cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, lamports: String(traderBefore - 5000) });
    expect(world.wallets.get(key.address)!.lamports).toBe(ownerBefore + traderBefore - 5000);
    expect(world.wallets.get(trader)!.lamports).toBe(5000);
    expect((await post("/api/plan/owner", { kind: "gas_back" }, cookie)).status).toBe(400); // nothing left above the fee
  });

  it("token checks from one network share a daily allowance across its wallets; another network has its own; a token checked today is free", async () => {
    // Seven tokens nobody checked yet, new for each preview (a token checked today is free: its verdict is reused).
    let batch = 0;
    const preview = async (key: TestKey, ip: string, mints = Array.from({ length: 7 }, (_, i) => addr(`net-share-${batch}-${i}`))) => {
      batch++;
      const { cookie } = await chief.signIn(key);
      const r = await chief.call<{ error?: string }>("/api/plan/tokens/preview", { method: "POST", body: { mints }, cookie, headers: { "cf-connecting-ip": ip } });
      seen.push(JSON.stringify(r.body));
      return r;
    };
    const net = "192.0.2.50";
    let used = 0;
    for (const key of planners.slice(0, 2))
      for (let i = 0; i < 4; i++) {
        expect((await preview(key, net)).status).toBe(200);
        used += 7;
      }
    expect(used).toBe(56);
    expect(used + 7).toBeGreaterThan(PLAN_CHECKS_PER_NETWORK_DAY);
    const over = await preview(planners[2], net); // 56 + 7 > PLAN_CHECKS_PER_NETWORK_DAY
    expect(over.status).toBe(429);
    expect(over.body.error).toBe(PLAN_CHECKS_NETWORK_FULL);
    // A token that passed a complete check today (BRK, checked by the plans set up above) costs nothing, so it goes
    // through on the full network, with no outside call. (These made-up tokens have no market facts: an incomplete
    // check, never kept, so they would be checked afresh.)
    const m = world.mark();
    const again = await preview(planners[2], net, [BREAKOUT_MINT]);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(world.since(m, "coingecko")).toEqual([]);
    // The first seven again: incomplete checks were not kept, so they are fresh, and the network's share is full.
    expect((await preview(planners[2], net, Array.from({ length: 7 }, (_, i) => addr(`net-share-0-${i}`)))).status).toBe(429);
    expect((await preview(planners[2], "192.0.2.51")).status).toBe(200);
  });

  it("plan token checks count the whole IPv6 /48: wallets on different /64s of one /48 share its daily share", async () => {
    let batch = 0;
    const preview = async (key: TestKey, ip: string) => {
      batch++;
      const { cookie } = await chief.signIn(key);
      expect((await post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
      const mints = Array.from({ length: 7 }, (_, i) => addr(`v6-share-${batch}-${i}`));
      return chief.call<{ error?: string }>("/api/plan/tokens/preview", { method: "POST", body: { mints }, cookie, headers: { "cf-connecting-ip": ip } });
    };
    const [x, y, z] = [await newKey(), await newKey(), await newKey()];
    for (const [key, ip] of [[x, "2001:db8:dd:1::1"], [y, "2001:db8:dd:2::1"]] as const) for (let i = 0; i < 4; i++) expect((await preview(key, ip)).status).toBe(200); // 56 of 60
    const over = await preview(z, "2001:db8:dd:3::1"); // a third /64 of the same /48
    expect(over.status).toBe(429);
    expect(over.body.error).toBe(PLAN_CHECKS_NETWORK_FULL);
    expect((await preview(z, "2001:db8:de::1")).status).toBe(200); // the next /48
  });

  it("the price watcher keeps a CoinGecko allowance of its own: when everything else is used up, token checks stop, prices go on", async () => {
    // Last in this file: it uses up the day's CoinGecko credits for everyone but the watcher.
    const budget = await chief.budget();
    const u = await budget.usage();
    await budget.record("coingecko_credits", u.coingecko_credits.cap - u.coingecko_credits.spent);
    const { cookie } = await chief.signIn(planners[2]);
    await chief.purgeCache();
    const r = await post<{ tokens: { why: string | null }[] }>("/api/plan/tokens/preview", { mints: [OTHER_MINT] }, cookie);
    expect(r.body.tokens[0].why).toMatch(/budget is used up/);
    const pw = await chief.priceWatch();
    await pw.forget();
    const before = (await pw.stats()).calls;
    const read = await pw.read("plan-reserve-check", [BREAKOUT_MINT]);
    expect(read).toMatchObject({ prices: { [BREAKOUT_MINT]: BREAKOUT_PRICE }, budgetOut: false });
    expect((await pw.stats()).calls).toBe(before + 1);
  });
  it("the desks' Solana allowance used up: the plan says so and token checks wait; the owner's controls still work", async () => {
    // Last in this file: it uses up the desks' Solana allowance for the day.
    const key = planners[0];
    const { cookie } = await chief.signIn(key);
    const budget = await chief.budget();
    const u = await budget.usage();
    await budget.record("helius_desk_credits", u.helius_desk_credits.cap - u.helius_desk_credits.spent);
    await pass(key);
    expect((await planOf(cookie)).problem).toBe(HELIUS_OUT_WORDS);
    expect((await post<{ error: string }>("/api/plan/tokens/preview", { mints: [OTHER_MINT] }, cookie)).body.error).toBe(PLAN_CHECKS_HELIUS_OUT);
    const w = await post<{ actionId: string; transaction: string }>("/api/plan/owner", { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000" }, cookie);
    expect(w.status).toBe(200);
    expect((await post("/api/plan/owner/submit", { actionId: w.body.actionId, signedTransaction: await signWire(w.body.transaction, key) }, cookie)).status).toBe(200);
  });
});
