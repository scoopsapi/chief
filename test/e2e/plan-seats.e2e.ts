// The plan account cap through the real Worker, with one place left (PLAN_ACCOUNT_CAP=1): starting a setup takes no
// place (so throwaway wallets can't hold them); the place is taken when a signed first step is about to be sent; the
// second wallet's signed first step is refused before anything is sent; the public count says what is really taken.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLANS_FULL, PLANS_FULL_NOT_SENT, type PlanState, type PlansPublic } from "../../src/core/follow/contract";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, testWrapSecret } from "./support/follow";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { World } from "./support/world";

const world = new World();
let chief: Chief;
const POOL = addr("pool:BRK-seats");

beforeAll(async () => {
  const ck = await newChiefKey();
  const fw = installFollowWorld(world, ck.address);
  fw.mint[BREAKOUT_MINT] = mintData();
  world.addMarket({ mint: BREAKOUT_MINT, symbol: "BRK", priceUsd: BREAKOUT_PRICE, reserveUsd: 2_000_000, topPool: POOL });
  world.addPool({ pool: POOL, reserveUsd: 2_000_000 });
  world.addInfo({ mint: BREAKOUT_MINT, holders: 50_000, top10Pct: 20 });
  chief = await startChief(world, { secrets: { FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", PLAN_KEY_WRAP: testWrapSecret(), PLAN_OPEN: "1", PLAN_ACCOUNT_CAP: "1" } });
});
afterAll(() => chief?.close());

type Progress = { setupId: string; next: { index: number; transaction: string } | null; error?: string; notSent?: boolean; full?: boolean };
async function seatCount() {
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  return (ns.get(ns.idFromName("plan-seats")) as unknown as { seatCount(): Promise<{ held: number; confirmed: number }> }).seatCount();
}
async function start(key: TestKey) {
  const { cookie } = await chief.signIn(key);
  expect((await chief.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
  const r = await chief.post<Progress>("/api/plan/setup", { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [BREAKOUT_MINT] }, cookie);
  return { cookie, r };
}
const submitFirst = async (key: TestKey, cookie: string, p: Progress) =>
  chief.post<Progress>("/api/plan/setup/step", { setupId: p.setupId, index: p.next!.index, signedTransaction: await signWire(p.next!.transaction, key) }, cookie);

describe("the plan account cap, one place left", () => {
  it("starting takes no place; the first signed first step takes it; the second is refused before anything is sent", async () => {
    const [a, b] = [await newKey(), await newKey()];
    const sa = await start(a);
    const sb = await start(b);
    expect([sa.r.status, sb.r.status]).toEqual([200, 200]);
    expect(await seatCount()).toEqual({ held: 0, confirmed: 0 }); // two setups started, nothing taken
    const one = await submitFirst(a, sa.cookie, sa.r.body);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(await seatCount()).toEqual({ held: 1, confirmed: 1 });
    const sent = world.sent.length;
    const refused = await submitFirst(b, sb.cookie, sb.r.body);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: PLANS_FULL_NOT_SENT, notSent: true, full: true });
    expect(world.sent.length).toBe(sent); // nothing went to Solana for b
    expect((await chief.call<PlanState>("/api/plan/state", { cookie: sb.cookie })).body.full).toBe(true);
    expect((await start(b)).r.body).toMatchObject({ error: PLANS_FULL, full: true });
    // The public count is the places really taken.
    expect((await chief.call<PlansPublic>("/api/public/plans")).body).toMatchObject({ open: true, cap: 1, taken: 1 });
    // a carries on: its later steps take nothing more.
    let p = one.body as Progress;
    while (p.next) p = (await chief.post<Progress>("/api/plan/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, a) }, sa.cookie)).body;
    expect((await chief.call<PlanState>("/api/plan/state", { cookie: sa.cookie })).body.account).not.toBeNull();
    expect(await seatCount()).toEqual({ held: 1, confirmed: 1 });
  });
});
