// An outbound request that never answers (lost under load, as seen in this runtime) must never leave the Danger Zone
// waiting forever: every call on its path has a time limit. Here the fake world leaves chosen requests hanging, and
// setup, a buy and a sale each end with a plain error or a retry, then go through once the world answers again.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type FollowState } from "../../src/core/follow/contract";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, newPushKey, pushBody, pushEvent, type FollowWorld, type PushKey } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { jupiterRoute, World } from "./support/world";

let chief: Chief;
let fw: FollowWorld;
let pushKey: PushKey;
const world = new World();
const owners: TestKey[] = [];
const POOL = addr("pool:BRK-hangs");

beforeAll(async () => {
  for (let i = 0; i < 2; i++) owners.push(await newKey());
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
      const output = q.get("outputMint")!;
      const amount = BigInt(q.get("amount")!);
      const out = input === USDC_MINT ? BigInt(Math.floor(Number(amount) / BREAKOUT_PRICE)) : BigInt(Math.floor(Number(amount) * BREAKOUT_PRICE));
      const { answer } = await jupiterRoute(q.get("taker")!, input, output, amount, out);
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    })();
  });
  chief = await startChief(world, {
    secrets: { FOLLOW_WALLETS: owners.map((o) => o.address).join(","), FOLLOW_PUSH_KEY_ID: pushKey.keyId, FOLLOW_PUSH_PUBKEY: pushKey.pubkey, FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1" },
  });
});
afterAll(() => chief?.close());

type Progress = { setupId: string; done: number[]; next: { index: number; transaction: string } | null; error?: string };
const stateOf = async (cookie: string) => (await chief.call<FollowState>("/api/follow/state", { cookie })).body;
const row = (s: FollowState, ticket: string) => s.journal.find((e) => e.ticketId.startsWith(ticket));
async function pass(key: TestKey) {
  // Each pass stands for a new minute: the shared price watcher reads afresh (a reading counts once, desk.ts).
  await (await chief.priceWatch()).age(60_000);
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  await (ns.get(ns.idFromName(`follow-${key.address}`)) as unknown as { tick(): Promise<unknown> }).tick();
}
async function sendPush(kind: Parameters<typeof pushEvent>[0], tradeSeq: number) {
  const body = pushBody([pushEvent(kind, tradeSeq)], pushKey.keyId);
  return chief.call("/api/follow/events", { method: "POST", body, headers: { "x-chief-signature": await pushKey.sign(body) } });
}
async function waitFor(cookie: string, pred: (s: FollowState) => boolean, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = await stateOf(cookie);
    if (pred(s)) return s;
    if (Date.now() > until) throw new Error(`never got there: ${JSON.stringify(s.journal.slice(0, 5).map((e) => [e.ticketId, e.state, e.why]))}`);
    await sleep(300);
  }
}
const timed = async <T,>(f: () => Promise<T>) => {
  const t = Date.now();
  const value = await f();
  return { value, ms: Date.now() - t };
};

describe("a request that never answers", () => {
  it("setup: a stalled read ends in a plain error (nothing signed), and the next try goes through", { timeout: 150_000 }, async () => {
    const key = owners[0];
    const { cookie } = await chief.signIn(key);
    expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
    // Both tries of the step's blockhash read hang: the request answers with an error instead of never.
    fw.hangNext((r) => r.service === "helius" && r.method === "getLatestBlockhash", 2);
    const stalled = await timed(() => chief.post<Progress>("/api/follow/setup", { depositUsd: 20, usdcDailyCapUsd: 15, perSwapMaxUsd: 5 }, cookie));
    expect(fw.hung.filter((h) => h.method === "getLatestBlockhash")).toHaveLength(2);
    expect(stalled.value.status).toBe(502);
    expect(stalled.ms).toBeLessThan(35_000);
    // One read hangs: asked again inside the limit, the start goes through.
    fw.hangNext((r) => r.service === "helius" && r.method === "getLatestBlockhash", 1);
    const slow = await timed(() => chief.post<Progress>("/api/follow/setup", { depositUsd: 20, usdcDailyCapUsd: 15, perSwapMaxUsd: 5 }, cookie));
    expect(slow.value.status, JSON.stringify(slow.value.body)).toBe(200);
    expect(slow.ms).toBeLessThan(25_000);
    // And the steps: one read on each hangs once (asked again inside the limit); every step still confirms.
    let p = slow.value.body;
    while (p.next) {
      fw.hangNext((r) => r.service === "helius" && r.method === "getLatestBlockhash", 1);
      expect(fw.simulateNow(p.next.transaction)).toBeNull();
      const r = await chief.post<Progress>("/api/follow/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, key) }, cookie);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      p = r.body;
    }
    expect(p.done).toEqual([1, 2, 3, 4]);
  });

  it("a buy: a stalled mint read keeps the buy queued with a note; the next pass buys it", { timeout: 150_000 }, async () => {
    const key = owners[0];
    const { cookie } = await chief.signIn(key);
    await waitFor(cookie, (s) => s.status === "watching");
    fw.hangNext((r) => r.service === "helius" && r.method === "getAccountInfo" && r.params[0] === BREAKOUT_MINT, 2);
    expect((await sendPush("opened", 1200)).status).toBe(200);
    let s = await waitFor(cookie, (x) => row(x, "tk:1200") !== undefined);
    expect(row(s, "tk:1200")).toMatchObject({ state: "note", side: "buy" });
    expect(row(s, "tk:1200")!.why).toMatch(/^an outside service failed \(Solana's RPC did not answer getAccountInfo/);
    await pass(key);
    s = await waitFor(cookie, (x) => row(x, "tk:1200")?.state === "landed");
    expect(s.positions.find((p) => p.tradeSeq === 1200)).toMatchObject({ status: "open" });
  });

  it("a sale: a stalled route request is another try; the sale lands in the same pass", { timeout: 150_000 }, async () => {
    const key = owners[0];
    const { cookie } = await chief.signIn(key);
    // Jupiter's client asks twice per call: both hang, so the first try of the sale fails; the next try goes through.
    fw.hangNext((r) => r.service === "jupiter", 2);
    expect((await sendPush("closed", 1200)).status).toBe(200);
    const s = await waitFor(cookie, (x) => row(x, "tk:1200:closed")?.state === "landed", 90_000);
    expect(fw.hung.filter((h) => h.service === "jupiter")).toHaveLength(2);
    expect(s.positions.find((p) => p.tradeSeq === 1200)).toMatchObject({ status: "closed" });
  });
});
