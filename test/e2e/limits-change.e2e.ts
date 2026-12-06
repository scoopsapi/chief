// "Change limits" end to end: the built Worker with its FollowDesk Durable Objects in workerd, the stand-in chain
// (FOLLOW_FAKE_CHAIN=1, test-only) and the fake world. A Breakout owner raises the account's on-chain limits through
// /api/follow/owner (one transaction), and copies then buy at the new size once the owner raises their own settings; a
// plan with five tokens changes its limits in two transactions through /api/plan/owner, half done in between (no buys,
// not a problem); and the refusals: bounds, the same numbers, other numbers mid-change, a wallet that isn't the
// owner's, a signed transaction other than the one built. (A wallet taken off the allowlist: test/follow.limits.test.ts.)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowState, type PlanState } from "../../src/core/follow/contract";
import { fakeEffect } from "../../src/core/follow/fakeChain";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, newPushKey, pushBody, pushEvent, testWrapSecret, type FollowWorld, type PushKey } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { jupiterRoute, World } from "./support/world";

let chief: Chief;
let fw: FollowWorld;
let pushKey: PushKey;
const world = new World();
let owner: TestKey;
let planner: TestKey;
let stranger: TestKey;
const POOL = addr("pool:limits");
/** Five tokens a plan may buy: more than fit one transaction with the old permission's removal (the fake chain: four). */
const MINTS = [BREAKOUT_MINT, ...[1, 2, 3, 4].map((i) => addr(`mint:limits-${i}`))];

beforeAll(async () => {
  owner = await newKey();
  planner = await newKey();
  stranger = await newKey();
  pushKey = await newPushKey();
  const ck = await newChiefKey();
  fw = installFollowWorld(world, ck.address);
  for (const [i, m] of MINTS.entries()) {
    fw.mint[m] = mintData();
    world.addMarket({ mint: m, symbol: i === 0 ? "BRK" : `LIM${i}`, priceUsd: BREAKOUT_PRICE, reserveUsd: 2_000_000, topPool: POOL });
    world.addInfo({ mint: m, holders: 50_000, top10Pct: 20 });
  }
  world.addPool({ pool: POOL, reserveUsd: 2_000_000 });
  world.overrides.push(({ service, url }) => {
    if (service !== "jupiter") return undefined;
    return (async () => {
      const q = url.searchParams;
      const input = q.get("inputMint")!;
      const amount = BigInt(q.get("amount")!);
      const out = input === USDC_MINT ? BigInt(Math.floor(Number(amount) / BREAKOUT_PRICE)) : BigInt(Math.floor(Number(amount) * BREAKOUT_PRICE));
      const { answer } = await jupiterRoute(q.get("taker")!, input, q.get("outputMint")!, amount, out);
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    })();
  });
  chief = await startChief(world, {
    secrets: {
      FOLLOW_WALLETS: owner.address,
      FOLLOW_PUSH_KEY_ID: pushKey.keyId,
      FOLLOW_PUSH_PUBKEY: pushKey.pubkey,
      FOLLOW_CHIEF_KEY: ck.secret,
      FOLLOW_FAKE_CHAIN: "1",
      PLAN_KEY_WRAP: testWrapSecret(),
      PLAN_OPEN: "1",
    },
  });
});
afterAll(() => chief?.close());

const cookies = new Map<string, string>();
async function cookieOf(key: TestKey) {
  if (!cookies.has(key.address)) cookies.set(key.address, (await chief.signIn(key)).cookie);
  return cookies.get(key.address)!;
}
type Progress = { setupId: string; done: number[]; next: { index: number; transaction: string } | null };
async function pass(name: string) {
  await (await chief.priceWatch()).age(60_000);
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  await (ns.get(ns.idFromName(name)) as unknown as { tick(): Promise<unknown> }).tick();
}
async function waitFor<S>(get: () => Promise<S>, pred: (s: S) => boolean, timeoutMs = 45_000): Promise<S> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = await get();
    if (pred(s)) return s;
    if (Date.now() > until) throw new Error(`never got there: ${JSON.stringify(s).slice(0, 600)}`);
    await sleep(250);
  }
}
const followState = async (key: TestKey) => (await chief.call<FollowState>("/api/follow/state", { cookie: await cookieOf(key) })).body;
const planState = async (key: TestKey) => (await chief.call<PlanState>("/api/plan/state", { cookie: await cookieOf(key) })).body;
async function setUpBreakout(key: TestKey) {
  const cookie = await cookieOf(key);
  expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
  let p = (await chief.post<Progress>("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie)).body;
  while (p.next) p = (await chief.post<Progress>("/api/follow/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, key) }, cookie)).body;
  return waitFor(() => followState(key), (s) => s.status === "watching");
}
/** Builds, signs as the owner and submits one limits change through `base`. */
async function limits(base: "/api/follow" | "/api/plan", key: TestKey, usdcDailyCapUsd: unknown, perSwapMaxUsd: unknown) {
  const cookie = await cookieOf(key);
  const built = await chief.post<{ actionId: string; transaction: string; more?: boolean; error?: string }>(`${base}/owner`, { kind: "limits", usdcDailyCapUsd, perSwapMaxUsd }, cookie);
  if (built.status !== 200) return { built, sent: null };
  expect(fw.simulateNow(built.body.transaction), "the wallet's simulation").toBeNull();
  const sent = await chief.post<{ ok?: boolean; more?: boolean; error?: string; notSent?: boolean }>(`${base}/owner/submit`, { actionId: built.body.actionId, signedTransaction: await signWire(built.body.transaction, key) }, cookie);
  return { built, sent };
}
const limitsSent = () => world.sent.map((s) => fakeEffect(s.wire)).filter((e) => e?.kind === "owner" && e.action === "limits");

describe("changing the on-chain limits, through the Worker", () => {
  it("Breakout: one owner-signed transaction; stored once it landed; copies buy at the new size once the owner's settings go up", async () => {
    const before = await setUpBreakout(owner);
    const cookie = await cookieOf(owner);
    // Refused before anything is built.
    expect((await limits("/api/follow", owner, 50, 25)).built.body.error).toBe("these are already the account's limits: nothing to change");
    expect((await limits("/api/follow", owner, 2_000, 25)).built.status).toBe(400);
    expect((await limits("/api/follow", owner, 100, 101)).built.body.error).toBe("the most per swap can't be more than the daily cap");
    // Someone else's wallet: no account of theirs to change, and the Breakout routes aren't open to it.
    expect((await chief.post("/api/follow/owner", { kind: "limits", usdcDailyCapUsd: 100, perSwapMaxUsd: 40 }, await cookieOf(stranger))).status).toBe(403);
    // A signed transaction that isn't the one built for this change (here: a stop): refused at the send, nothing sent.
    const built0 = await chief.post<{ actionId: string; transaction: string }>("/api/follow/owner", { kind: "limits", usdcDailyCapUsd: 100, perSwapMaxUsd: 40 }, cookie);
    const other = await chief.post<{ actionId: string; transaction: string }>("/api/follow/owner", { kind: "stop" }, cookie);
    const swapped = await chief.post<{ notSent?: boolean }>("/api/follow/owner/submit", { actionId: built0.body.actionId, signedTransaction: await signWire(other.body.transaction, owner) }, cookie);
    expect(swapped.status).toBe(403);
    expect(swapped.body.notSent).toBe(true);
    expect(limitsSent()).toHaveLength(0);
    // The owner's own signature: one transaction, the removal and the new permission together.
    const { built, sent } = await limits("/api/follow", owner, 100, 40);
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    expect(built.body.more).toBeUndefined();
    expect(fakeEffect(built.body.transaction)).toMatchObject({ kind: "owner", action: "limits", part: "both", cap: "100", swap: "40" });
    expect(sent!.status, JSON.stringify(sent!.body)).toBe(200);
    expect(sent!.body.ok).toBe(true);
    const s = await followState(owner);
    expect(s.account).toEqual({ ...before.account!, usdcDailyCapUsd: 100, perSwapMaxUsd: 40, buyPolicy: s.account!.buyPolicy });
    expect(s.account!.buyPolicy).not.toBe(before.account!.buyPolicy);
    expect(s.settings).toEqual(before.settings);
    expect(s.status).toBe("watching");
    expect(s.journal.find((e) => e.ticketId.startsWith("note:limits:"))!.why).toBe(
      "Your account's limits on chain are now $40.00 a swap and $100.00 a day (they were $25.00 and $50.00). Your own settings were not changed: raise them in Settings for bigger buys.",
    );
    // The owner raises their own settings, and Breakout's next buy is copied at the new size.
    const kept = await chief.post<{ settings: FollowState["settings"] }>("/api/follow/settings", { settings: { ...s.settings, perTradeUsd: 40, perDayUsd: 100, maxOpenUsd: 200 } }, cookie);
    expect(kept.body.settings).toMatchObject({ perTradeUsd: 40, perDayUsd: 100 });
    const body = pushBody([pushEvent("opened", 7001, { traderPaidUsd: 400 })], pushKey.keyId);
    expect((await chief.call("/api/follow/events", { method: "POST", body, headers: { "x-chief-signature": await pushKey.sign(body) } })).status).toBe(200);
    const copied = await waitFor(() => followState(owner), (x) => x.journal.some((e) => e.ticketId.includes("tk:7001:opened") && e.side === "buy" && e.state === "landed"));
    expect(copied.journal.find((e) => e.ticketId.includes("tk:7001:opened") && e.side === "buy")!.usd).toBe(40);
  });

  it("a plan with five tokens: two transactions, half done in between (no buys, not a problem), only the same numbers finish it", async () => {
    const cookie = await cookieOf(planner);
    expect((await chief.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
    let p = (await chief.post<Progress>("/api/plan/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25, buyMints: MINTS }, cookie)).body;
    expect(p.setupId, JSON.stringify(p)).toBeTruthy();
    while (p.next) p = (await chief.post<Progress>("/api/plan/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, planner) }, cookie)).body;
    await pass(`plan-${planner.address}`);
    const before = await waitFor(() => planState(planner), (s) => s.status === "running");
    expect((await limits("/api/plan", planner, 101, 25)).built.body.error).toBe("the daily cap must be between $1 and $100 while plans are in beta");
    const first = await limits("/api/plan", planner, 80, 30);
    expect(first.built.body.more).toBe(true);
    expect(fakeEffect(first.built.body.transaction)).toMatchObject({ action: "limits", part: "remove" });
    expect(first.sent!.body).toMatchObject({ ok: true, more: true });
    await pass(`plan-${planner.address}`);
    let s = await planState(planner);
    expect(s.limitsChange).toMatchObject({ usdcDailyCapUsd: 80, perSwapMaxUsd: 30 });
    expect(s.account).toEqual(before.account);
    expect(s.status).toBe("running");
    expect(s.problem).toBe(null);
    expect(s.revokedAt ?? null).toBe(null);
    // Other numbers, or a token change, mid-change: refused.
    expect((await limits("/api/plan", planner, 80, 20)).built.status).toBe(409);
    expect((await chief.post("/api/plan/owner", { kind: "tokens", buyMints: [BREAKOUT_MINT] }, cookie)).status).toBe(409);
    // The same numbers: the new permission alone.
    const second = await limits("/api/plan", planner, 80, 30);
    expect(second.built.body.more).toBeUndefined();
    expect(fakeEffect(second.built.body.transaction)).toMatchObject({ action: "limits", part: "create" });
    expect(second.sent!.body.ok).toBe(true);
    s = await planState(planner);
    expect(s.limitsChange).toBe(null);
    expect(s.account).toEqual({ ...before.account!, usdcDailyCapUsd: 80, perSwapMaxUsd: 30, buyPolicy: s.account!.buyPolicy });
    expect(s.account!.buyMints).toEqual(MINTS);
    expect(s.status).toBe("running");
  });
});
