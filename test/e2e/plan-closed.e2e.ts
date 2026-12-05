// PLAN_OPEN and PLAN_KEY_WRAP through the real Worker. A plan set up while plans were open is moved, as stored, into a
// Worker where PLAN_OPEN is unset (same PLAN_KEY_WRAP, same fake chain): no new plan can start there, but the existing
// plan still sells, withdraws and tops up its gas. A Worker without PLAN_KEY_WRAP says plans aren't configured.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowRule, type PlanState } from "../../src/core/follow/contract";
import { PLANS_NOT_CONFIGURED } from "../../src/core/follow/desk";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, testWrapSecret } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { jupiterRoute, World } from "./support/world";

const world = new World();
const WRAP = testWrapSecret();
const POOL = addr("pool:BRK-closed");
let open: Chief;
let closed: Chief;
let unconfigured: Chief;
let listed: Chief;
let planner: TestKey;
let newcomer: TestKey;
let secrets: Record<string, string>;

beforeAll(async () => {
  planner = await newKey();
  newcomer = await newKey();
  const ck = await newChiefKey();
  const fw = installFollowWorld(world, ck.address);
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
  secrets = { FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", PLAN_KEY_WRAP: WRAP };
  open = await startChief(world, { secrets: { ...secrets, PLAN_OPEN: "1" } });
});
afterAll(async () => {
  await open?.close();
  await closed?.close();
  await unconfigured?.close();
  await listed?.close();
});

type Progress = { setupId: string; next: { index: number; transaction: string } | null };
const name = (key: TestKey) => `plan-${key.address}`;
async function pass(chief: Chief, key: TestKey) {
  // Each pass stands for a new minute: the shared price watcher reads afresh (a reading counts once, desk.ts).
  await (await chief.priceWatch()).age(60_000);
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  await (ns.get(ns.idFromName(name(key))) as unknown as { tick(): Promise<unknown> }).tick();
}
async function waitFor(chief: Chief, cookie: string, pred: (s: PlanState) => boolean) {
  const until = Date.now() + 45_000;
  for (;;) {
    const s = (await chief.call<PlanState>("/api/plan/state", { cookie })).body;
    if (pred(s)) return s;
    if (Date.now() > until) throw new Error(`never got there: ${JSON.stringify([s.status, s.problem, s.journal.slice(0, 6).map((e) => [e.ticketId, e.state, e.why])])}`);
    await sleep(300);
  }
}
async function addRule(chief: Chief, cookie: string, rule: unknown) {
  const p = await chief.post<{ ok: boolean; previewId: string }>("/api/plan/rules/preview", { rule }, cookie);
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  return (await chief.post<{ rule: FollowRule }>("/api/plan/rules", { previewId: p.body.previewId }, cookie)).body.rule.id;
}
const AMOUNTS = { depositUsd: 50, usdcDailyCapUsd: 25, perSwapMaxUsd: 10, buyMints: [BREAKOUT_MINT] };

describe("PLAN_OPEN gates new setups only", () => {
  it("a plan set up while open keeps selling, withdrawing and topping up its gas once plans close; no new plan starts", async () => {
    // Open: set up and buy.
    let { cookie } = await open.signIn(planner);
    expect((await open.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
    let p = (await open.post<Progress>("/api/plan/setup", AMOUNTS, cookie)).body;
    while (p.next) p = (await open.post<Progress>("/api/plan/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, planner) }, cookie)).body;
    await open.post("/api/plan/settings", { settings: { perTradeUsd: 10, maxOpenUsd: 50, perDayUsd: 30, minUsd: 1 } }, cookie);
    await waitFor(open, cookie, (s) => s.status === "running" && !!s.trader);
    await addRule(open, cookie, { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 5 }, once: true });
    await open.purgeCache();
    await pass(open, planner);
    await pass(open, planner);
    await waitFor(open, cookie, (s) => s.positions.some((q) => q.status === "open"));
    // Move the plan's stored desk, as it is, to a Worker where plans are closed (same wrap secret, same chain).
    const st = await open.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name: name(planner) });
    const rows = await st.exec<{ k: string; v: string }>("SELECT k, v FROM kv");
    await open.close();
    open = undefined as unknown as Chief;
    closed = await startChief(world, { secrets });
    ({ cookie } = await closed.signIn(planner));
    expect((await closed.call<PlanState>("/api/plan/state", { cookie })).body.open).toBe(false); // makes the desk's table
    await closed.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name: name(planner) }).catch(() => {});
    const to = await closed.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name: name(planner) });
    for (const r of rows) await to.exec("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)", r.k, r.v);
    await closed.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name: name(planner) }).catch(() => {});
    const s0 = await waitFor(closed, cookie, (s) => s.status === "running");
    expect(s0.open).toBe(false);

    // A new plan can't start.
    const nc = (await closed.signIn(newcomer)).cookie;
    expect((await closed.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, nc)).status).toBe(200);
    const refused = await closed.post<{ error: string }>("/api/plan/setup", AMOUNTS, nc);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/^Plans are closed during the beta/);

    // The existing plan still sells (signed by its own key, opened here), withdraws and tops up.
    const at = new Date(Date.now() + 1_000).toISOString();
    const sell = await addRule(closed, cookie, { scope: { kind: "any_token" }, trigger: { kind: "at_time", at }, action: { kind: "sell", sharePct: 100 }, once: true });
    await sleep(1_100);
    await closed.purgeCache();
    await pass(closed, planner);
    await waitFor(closed, cookie, (s) => s.journal.some((e) => e.ruleId === sell && e.side === "sell" && e.state === "landed"));
    const w = await closed.post<{ actionId: string; transaction: string }>("/api/plan/owner", { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" }, cookie);
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    expect((await closed.post("/api/plan/owner/submit", { actionId: w.body.actionId, signedTransaction: await signWire(w.body.transaction, planner) }, cookie)).status).toBe(200);
    const g = await closed.post<{ actionId: string; transaction: string }>("/api/plan/owner", { kind: "gas", amountRaw: "10000000" }, cookie);
    expect(g.status).toBe(200);
    expect((await closed.post("/api/plan/owner/submit", { actionId: g.body.actionId, signedTransaction: await signWire(g.body.transaction, planner) }, cookie)).status).toBe(200);
  });

  it("without PLAN_KEY_WRAP, plans say they aren't configured and nothing starts", async () => {
    unconfigured = await startChief(new World(), { secrets: { FOLLOW_FAKE_CHAIN: "1", PLAN_OPEN: "1" } });
    const { cookie } = await unconfigured.signIn(newcomer);
    const s = (await unconfigured.call<PlanState>("/api/plan/state", { cookie })).body;
    expect(s).toMatchObject({ open: false, problem: PLANS_NOT_CONFIGURED, trader: null });
    expect((await unconfigured.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
    const r = await unconfigured.post<{ error: string }>("/api/plan/setup", AMOUNTS, cookie);
    expect(r.status).toBe(503);
    expect(r.body.error).toBe(PLANS_NOT_CONFIGURED);
  });
});

describe("PLAN_OPEN as a list of wallets", () => {
  it("opens plans only to the listed wallets (spaces and bad entries ignored); anyone else sees them closed", async () => {
    const tester = await newKey();
    const other = await newKey();
    listed = await startChief(world, { secrets: { ...secrets, PLAN_OPEN: ` 1x, not-a-wallet ,, ${tester.address} ,*` } });
    const t = (await listed.signIn(tester)).cookie;
    const o = (await listed.signIn(other)).cookie;
    expect((await listed.call<PlanState>("/api/plan/state", { cookie: t })).body.open).toBe(true);
    expect((await listed.call<PlanState>("/api/plan/state", { cookie: o })).body.open).toBe(false);
    for (const c of [t, o]) expect((await listed.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, c)).status).toBe(200);
    const refused = await listed.post<{ error: string }>("/api/plan/setup", AMOUNTS, o);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/^Plans are closed during the beta/);
    const started = await listed.post<Progress>("/api/plan/setup", AMOUNTS, t);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.next).not.toBeNull();
    // The other wallet stays closed afterwards too, and its desk made no key.
    expect((await listed.call<PlanState>("/api/plan/state", { cookie: o })).body).toMatchObject({ open: false, trader: null });
  });
});

