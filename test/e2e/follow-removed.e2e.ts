// A Breakout owner taken off FOLLOW_WALLETS, through the real Worker. The owner's desk is set up and copying in a Worker
// where they are listed, then moved, as stored, to one where they aren't (same chain, same world): their state and money
// controls stay open (withdraw), everything else is closed (setup, settings, acceptance), and the desk makes no new
// copies while Breakout's exit still sells what it holds. A wallet that never had an account still gets nothing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type FollowState } from "../../src/core/follow/contract";
import { fakeEffect } from "../../src/core/follow/fakeChain";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, newPushKey, pushBody, pushEvent, siteBody, siteCard, type PushKey } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { jupiterRoute, World } from "./support/world";

const world = new World();
const POOL = addr("pool:BRK-removed");
let listed: Chief;
let removed: Chief;
let owner: TestKey;
let stranger: TestKey;
let secrets: Record<string, string>;
let pushKey: PushKey;

beforeAll(async () => {
  owner = await newKey();
  stranger = await newKey();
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
      const out = input === USDC_MINT ? BigInt(Math.floor(Number(amount) / BREAKOUT_PRICE)) : BigInt(Math.floor(Number(amount) * BREAKOUT_PRICE));
      const { answer } = await jupiterRoute(q.get("taker")!, input, q.get("outputMint")!, amount, out);
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    })();
  });
  (fw as { site: unknown }).site = siteBody([]);
  pushKey = await newPushKey();
  secrets = { FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", FOLLOW_PUSH_KEY_ID: pushKey.keyId, FOLLOW_PUSH_PUBKEY: pushKey.pubkey };
  listed = await startChief(world, { secrets: { ...secrets, FOLLOW_WALLETS: owner.address } });
  (globalThis as { __fw?: unknown }).__fw = fw;
});
afterAll(async () => {
  await listed?.close();
  await removed?.close();
});

type Progress = { setupId: string; next: { index: number; transaction: string } | null };
const name = (k: TestKey) => `follow-${k.address}`;
async function pass(chief: Chief, k: TestKey) {
  // Each pass stands for a new minute: the shared price watcher reads afresh (a reading counts once, desk.ts).
  await (await chief.priceWatch()).age(60_000);
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  await (ns.get(ns.idFromName(name(k))) as unknown as { tick(): Promise<unknown> }).tick();
}
async function waitFor(chief: Chief, cookie: string, pred: (s: FollowState) => boolean) {
  const until = Date.now() + 45_000;
  for (;;) {
    const s = (await chief.call<FollowState>("/api/follow/state", { cookie })).body;
    if (pred(s)) return s;
    if (Date.now() > until) throw new Error(`never got there: ${JSON.stringify(s.journal?.slice(0, 6).map((e) => [e.ticketId, e.state, e.why]))}`);
    await sleep(300);
  }
}
const fw = () => (globalThis as unknown as { __fw: { site: unknown } }).__fw;
const row = (s: FollowState, part: string) => s.journal.find((e) => e.ticketId.startsWith(part));

describe("a Breakout owner taken off the allowlist", () => {
  it("keeps state and money controls, gets no new copies, and Breakout's exit still sells what is held", async () => {
    // Listed: set up and copy trade 800 from the site.
    let { cookie } = await listed.signIn(owner);
    expect((await listed.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
    let p = (await listed.post<Progress>("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie)).body;
    while (p.next) p = (await listed.post<Progress>("/api/follow/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, owner) }, cookie)).body;
    // The first read of the site comes before Breakout's new trade (what is there at setup is never copied).
    await waitFor(listed, cookie, (s) => s.status === "watching" && s.feed.lastCheckedAt !== null);
    const openedAt = new Date().toISOString();
    fw().site = siteBody([siteCard(800, { openedAt })]);
    await pass(listed, owner);
    await waitFor(listed, cookie, (s) => row(s, "tk:800:opened")?.state === "landed");
    // Move the desk (and the push ledger with its list of owners), as stored, to a Worker where the owner is no longer listed.
    await pass(listed, owner); // a pass with the account puts the owner on the push list
    const rows = await (await listed.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name: name(owner) })).exec<{ k: string; v: string }>("SELECT k, v FROM kv");
    const feedRows = await (await listed.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name: "follow-feed" })).exec<{ k: string; v: string }>("SELECT k, v FROM kv");
    expect(feedRows.find((r) => r.k === "owners")!.v).toContain(owner.address);
    await listed.close();
    listed = undefined as unknown as Chief;
    removed = await startChief(world, { secrets: { ...secrets, FOLLOW_WALLETS: stranger.address } });
    ({ cookie } = await removed.signIn(owner));
    expect((await removed.call("/api/follow/state", { cookie })).body).toEqual({ allowed: false }); // nothing stored here yet
    await removed.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name: name(owner) }).catch(() => {});
    const to = await removed.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name: name(owner) });
    await to.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    for (const r of rows) await to.exec("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)", r.k, r.v);
    await removed.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name: name(owner) }).catch(() => {});
    await removed.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name: "follow-feed" }).catch(() => {});
    const feed = await removed.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name: "follow-feed" });
    await feed.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    for (const r of feedRows) await feed.exec("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)", r.k, r.v);
    await removed.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name: "follow-feed" }).catch(() => {});

    // State and money controls stay open; nothing else does.
    const s0 = await waitFor(removed, cookie, (s) => !!s.account);
    expect(s0.positions.find((x) => x.tradeSeq === 800)!.status).toBe("open");
    const w = await removed.post<{ actionId: string; transaction: string }>("/api/follow/owner", { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" }, cookie);
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    expect((await removed.post("/api/follow/owner/submit", { actionId: w.body.actionId, signedTransaction: await signWire(w.body.transaction, owner) }, cookie)).status).toBe(200);
    for (const path of ["/api/follow/accept", "/api/follow/settings", "/api/follow/setup"]) expect((await removed.post(path, {}, cookie)).status, path).toBe(403);

    // A new Breakout trade: not copied. Breakout's exit of 800: sold.
    fw().site = siteBody([siteCard(800, { openedAt }), siteCard(801, { openedAt: new Date().toISOString() })]);
    await pass(removed, owner);
    let s = await waitFor(removed, cookie, (x) => !!row(x, "tk:801:opened"));
    expect(row(s, "tk:801:opened")).toMatchObject({ state: "skipped", why: "this wallet is no longer on the Danger Zone list: no new copies; sells and backstops go on" });
    // Breakout's exit comes by push (the owner is off the list, but holds trade 800): it is sold.
    const body = pushBody([pushEvent("closed", 800)], pushKey.keyId);
    expect((await removed.call("/api/follow/events", { method: "POST", body, headers: { "x-chief-signature": await pushKey.sign(body) } })).status).toBe(200);
    s = await waitFor(removed, cookie, (x) => row(x, "tk:800:closed")?.state === "landed");
    expect(s.positions.find((x) => x.tradeSeq === 800)!.status).toBe("closed");
    const vault = s.account!.vault;
    expect(world.sent.map((x) => fakeEffect(x.wire)).filter((e) => e?.kind === "swap" && e.vault === vault).map((e) => e!.side)).toEqual(["buy", "sell"]);

    // A wallet that never had an account gets nothing, and nothing is made for it.
    const other = (await removed.signIn(await newKey())).cookie;
    expect((await removed.call("/api/follow/state", { cookie: other })).body).toEqual({ allowed: false });
    expect((await removed.post("/api/follow/owner", { kind: "withdraw", mint: USDC_MINT, amountRaw: "1" }, other)).status).toBe(403);
  });
});
