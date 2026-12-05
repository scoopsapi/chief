// The redesign's server pieces through the real Worker: Add money on a plan (signed by the owner, checked, journaled,
// put in / taken out / now worth, the beta limit); the public Breakout record (no session, public fields only, cached:
// one read of the site for many visitors); the plan account cap (PLAN_ACCOUNT_CAP: a new wallet past it is refused,
// one that has a plan never is); and the rule form's market panel (signed in, saved per token, counted per wallet and
// in the CoinGecko budget).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MARKET_PANEL_CREDITS, MARKET_PANEL_DAILY_CREDITS, MARKET_PANELS_PER_NETWORK_HOUR } from "../../src/core/follow/marketPanel";
import { PUBLIC_RECORD_PER_NETWORK_HOUR } from "../../src/core/follow/publicRecord";
import { BREAKOUT_PUBLIC_TTL_S, MARKET_PANELS_PER_HOUR, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_MAX_DEPOSIT_USD, PLANS_FULL, type BreakoutPublic, type MarketPanel, type PlanState } from "../../src/core/follow/contract";
import { fakeEffect } from "../../src/core/follow/fakeChain";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, siteBody, siteCard, testWrapSecret, type FollowWorld } from "./support/follow";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { World } from "./support/world";

let chief: Chief;
let fw: FollowWorld;
const world = new World();
const POOL = addr("pool:BRK-redesign");
const planners: TestKey[] = [];

beforeAll(async () => {
  for (let i = 0; i < 3; i++) planners.push(await newKey());
  const ck = await newChiefKey();
  fw = installFollowWorld(world, ck.address);
  fw.mint[BREAKOUT_MINT] = mintData();
  world.addMarket({ mint: BREAKOUT_MINT, symbol: "BRK", name: "Breakout Token", priceUsd: BREAKOUT_PRICE, reserveUsd: 2_000_000, topPool: POOL, change24hPct: -3.24 });
  world.addPool({ pool: POOL, reserveUsd: 2_000_000 });
  world.addInfo({ mint: BREAKOUT_MINT, holders: 50_000, top10Pct: 20 });
  // A cap of one plan account, so the second wallet finds plans full.
  chief = await startChief(world, { secrets: { FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", PLAN_KEY_WRAP: testWrapSecret(), PLAN_OPEN: "1", PLAN_ACCOUNT_CAP: "1" } });
});
afterAll(() => chief?.close());

/** The counter shard a wallet's limits live in (src/worker/limits.ts shardName, 16 shards). */
function shardOf(id: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `limits-${h % 16}`;
}
/** The plan's warning accepted (a new market panel read needs it). */
async function acceptPlan(cookie: string) {
  expect((await chief.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
}
/** A market panel ask, from one network (cf-connecting-ip) when given. */
const panel = <T = MarketPanel & { error?: string }>(mint: string, cookie: string, ip?: string, on: Chief = chief) => on.call<T>(`/api/plan/market?mint=${mint}`, { cookie, headers: ip ? { "cf-connecting-ip": ip } : undefined });
type Progress = { setupId: string; done: number[]; next: { index: number; transaction: string } | null; error?: string; full?: boolean };
const planOf = async (cookie: string) => (await chief.call<PlanState>("/api/plan/state", { cookie })).body;
async function setUpPlan(key: TestKey, depositUsd = 60) {
  const { cookie } = await chief.signIn(key);
  expect((await chief.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
  const first = await chief.post<Progress>("/api/plan/setup", { depositUsd, usdcDailyCapUsd: 20, perSwapMaxUsd: 10, buyMints: [BREAKOUT_MINT] }, cookie);
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  let p = first.body;
  while (p.next) p = (await chief.post<Progress>("/api/plan/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, key) }, cookie)).body;
  return cookie;
}
async function ownerAction(key: TestKey, cookie: string, body: Record<string, unknown>) {
  const a = await chief.post<{ actionId: string; transaction: string; error?: string }>("/api/plan/owner", body, cookie);
  if (a.status !== 200) return { a, done: null };
  const done = await chief.post<{ ok: boolean; signature: string; confirmed: boolean }>("/api/plan/owner/submit", { actionId: a.body.actionId, signedTransaction: await signWire(a.body.transaction, key) }, cookie);
  return { a, done };
}

describe("Add money on a plan, through the Worker", () => {
  it("the owner's USDC goes in, the money record shows put in / now worth, and the beta limit counts everything put in", async () => {
    const key = planners[0];
    const cookie = await setUpPlan(key, 60);
    world.setWallet(key.address, [{ label: "owner usdc", mint: USDC_MINT, amount: 500_000_000n, decimals: 6 }]);
    let s = await planOf(cookie);
    expect(s.money).toMatchObject({ putInUsd: 60, takenOutUsd: 0, estimated: false });
    expect(s.full).toBe(false);
    const { a, done } = await ownerAction(key, cookie, { kind: "deposit", amountRaw: "25000000" });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(fakeEffect(a.body.transaction)).toMatchObject({ action: "deposit", from: key.address, amount: "25000000", vault: s.account!.vault });
    expect(done!.status, JSON.stringify(done!.body)).toBe(200);
    s = await planOf(cookie);
    expect(s.money).toMatchObject({ putInUsd: 85, nowUsd: 85, gainUsd: 0 });
    expect(s.journal.find((j) => j.transfer === "deposit")).toMatchObject({ usd: 25, state: "landed" });
    expect(s.transfers!.map((t) => t.usd)).toEqual([60, 25]);
    const over = await chief.post<{ error: string; roomUsd: number }>("/api/plan/owner", { kind: "deposit", amountRaw: "16000000" }, cookie);
    expect(over.status).toBe(400);
    expect(over.body).toMatchObject({ roomUsd: 15, error: `You can add at most $15.00 more: everything put in counts toward the $${PLAN_MAX_DEPOSIT_USD} limit while plans are in beta.` });
  });

  it("past the plan account cap a new wallet sees full and is refused plainly; the wallet with a plan is untouched", async () => {
    const { cookie } = await chief.signIn(planners[1]);
    expect((await chief.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
    const s = await planOf(cookie);
    expect(s).toMatchObject({ open: true, full: true, status: "not_set_up" });
    const before = world.mark();
    const r = await chief.post<Progress>("/api/plan/setup", { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [BREAKOUT_MINT] }, cookie);
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: PLANS_FULL, full: true });
    expect(world.since(before, "coingecko")).toHaveLength(0); // no token checks spent
    // The first wallet keeps every control and its Add money.
    const owner = await chief.signIn(planners[0]);
    expect((await planOf(owner.cookie)).full).toBe(false);
    for (const body of [{ kind: "deposit", amountRaw: "1000000" }, { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" }, { kind: "stop" }]) expect((await chief.post("/api/plan/owner", body, owner.cookie)).status, JSON.stringify(body)).toBe(200);
  });

  it("a plan made before the cap existed (no seat recorded yet) never reads as full, even with every seat taken", async () => {
    const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name: "plan-seats" });
    const before = (await st.exec<{ v: string }>("SELECT v FROM kv WHERE k = 'seats'"))[0].v;
    // Every seat taken by someone else; this wallet's plan has none.
    await st.exec("UPDATE kv SET v = ? WHERE k = 'seats'", JSON.stringify({ [addr("someone-else")]: { at: Date.now(), confirmed: true } }));
    try {
      const owner = await chief.signIn(planners[0]);
      expect((await planOf(owner.cookie)).full).toBe(false);
      expect((await chief.post("/api/plan/owner", { kind: "deposit", amountRaw: "1000000" }, owner.cookie)).status).toBe(200);
    } finally {
      await st.exec("UPDATE kv SET v = ? WHERE k = 'seats'", before);
    }
  });
});

describe("the public Breakout record", () => {
  it("anyone can read it without a session: Breakout's own published trades and totals, nothing else, read from the site once for many visitors", async () => {
    fw.site = siteBody([
      siteCard(501, { open: false, closedAt: new Date().toISOString(), pnlUsd: 12.5, pnlPct: 12.5, inUsd: 100, exitReason: "take_profit" }),
      siteCard(502, { open: false, closedAt: new Date().toISOString(), pnlUsd: -4, pnlPct: -4, inUsd: 100, exitReason: "stop" }),
      siteCard(503, {}),
      siteCard(504, { profile: "reversal" }), // another trader: never shown
    ]);
    const before = world.mark();
    const first = await chief.call<BreakoutPublic>("/api/public/breakout");
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    expect(Number(first.headers.get("cache-control")!.split("=")[1])).toBeLessThanOrEqual(BREAKOUT_PUBLIC_TTL_S);
    const b = first.body;
    expect(b.trades.map((t) => t.seq)).toEqual([503, 502, 501]);
    expect(b.totals).toEqual({ closed: 2, open: 1, wins: 1, winRatePct: 50, pnlUsd: 8.5, inUsd: 200 });
    // Exactly the public fields (no owner, account, copy or signature in any trade).
    for (const t of b.trades) expect(Object.keys(t).sort()).toEqual(["closedAt", "exitReason", "inUsd", "mint", "open", "openedAt", "plan", "pnlPct", "pnlUsd", "seq", "symbol"]);
    expect(Object.keys(b).sort()).toEqual(["readAt", "totals", "trades", "updatedAt"]);
    // Many visitors: the site is read once.
    for (let i = 0; i < 5; i++) expect((await chief.call<BreakoutPublic>("/api/public/breakout")).body.trades).toHaveLength(3);
    expect(world.since(before, "bumpwise")).toHaveLength(1);
    // Another Cloudflare location (its edge cache empty) still reads the shared copy, not the site.
    await chief.mf.purgeCache(); // the edge cache only; the shared cache stays
    expect((await chief.call<BreakoutPublic>("/api/public/breakout")).body.readAt).toBe(b.readAt);
    expect(world.since(before, "bumpwise")).toHaveLength(1);
    // A signed-in wallet's cookie changes nothing about it.
    const { cookie } = await chief.signIn(planners[0]);
    expect((await chief.call<BreakoutPublic>("/api/public/breakout", { cookie })).body.totals).toEqual(b.totals);
  });
});

describe("the public Breakout record's limits", () => {
  it(`one network may ask ${PUBLIC_RECORD_PER_NETWORK_HOUR} times an hour (cached answers included); then refused plainly with Retry-After`, async () => {
    const ip = "198.51.100.40";
    for (let i = 0; i < PUBLIC_RECORD_PER_NETWORK_HOUR; i++) expect((await chief.call("/api/public/breakout", { headers: { "cf-connecting-ip": ip } })).status).toBe(200);
    const over = await chief.call<{ error: string }>("/api/public/breakout", { headers: { "cf-connecting-ip": ip } });
    expect(over.status).toBe(429);
    expect(over.body.error).toBe("Too many asks for Breakout's record from your network this hour. Try again later.");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await chief.call("/api/public/breakout", { headers: { "cf-connecting-ip": "198.51.100.41" } })).status).toBe(200);
  });

  it("a site that is down, with no last good copy: said plainly, and asked again only after 30 s", async () => {
    const down = new World();
    down.overrides.push(({ service, url }) => (service === "bumpwise" && url.pathname === "/data/site.json" ? new Response("down", { status: 503 }) : undefined));
    const c = await startChief(down);
    try {
      for (let i = 0; i < 5; i++) {
        const r = await c.call<{ error: string }>("/api/public/breakout");
        expect(r.status).toBe(502);
        expect(r.body.error).toBe("Breakout's record couldn't be read just now. Try again in a minute.");
      }
      expect(down.requests.filter((q) => q.service === "bumpwise")).toHaveLength(1); // one read for five visitors
    } finally {
      await c.close();
    }
  });
});

describe("the rule form's market panel", () => {
  it("needs a session and a token address", async () => {
    expect((await chief.call(`/api/plan/market?mint=${BREAKOUT_MINT}`)).status).toBe(401);
    const { cookie } = await chief.signIn(planners[2]);
    expect((await chief.call("/api/plan/market?mint=not-an-address", { cookie })).status).toBe(400);
  });

  it("names the token with its logo, price, 24-hour change and chart; saved for everyone, so a second look costs nothing", async () => {
    const { cookie } = await chief.signIn(planners[2]);
    await acceptPlan(cookie);
    const before = world.mark();
    const budgetBefore = (await (await chief.budget()).usage()).coingecko_credits.spent;
    const r = await chief.call<MarketPanel>(`/api/plan/market?mint=${BREAKOUT_MINT}`, { cookie });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ mint: BREAKOUT_MINT, symbol: "BRK", name: "Breakout Token", priceUsd: BREAKOUT_PRICE, change24hPct: -3.2, saved: false });
    expect(r.body.logoUrl).toMatch(/^https:\/\/coin-images\.coingecko\.com\//);
    expect(r.body.chart.length).toBeGreaterThan(10);
    expect(r.body.chart.every((p, i, all) => i === 0 || Date.parse(p.at) > Date.parse(all[i - 1].at))).toBe(true);
    const spent = world.since(before, "coingecko").length;
    expect(spent).toBeGreaterThan(0);
    expect((await (await chief.budget()).usage()).coingecko_credits.spent).toBeGreaterThan(budgetBefore);
    // Another wallet, same token: the saved answer, no outside call.
    const other = await chief.signIn(planners[0]);
    const again = await chief.call<MarketPanel>(`/api/plan/market?mint=${BREAKOUT_MINT}`, { cookie: other.cookie });
    expect(again.body).toMatchObject({ saved: true, at: r.body.at });
    expect(world.since(before, "coingecko").length).toBe(spent);
  });

  it(`a wallet may look at ${MARKET_PANELS_PER_HOUR} new tokens an hour; past it, refused plainly with Retry-After; an unknown token is given back`, async () => {
    const key = await newKey();
    const { cookie } = await chief.signIn(key);
    await acceptPlan(cookie);
    const unknown = addr("mint:nobody-knows");
    const u = await chief.call<{ error: string }>(`/api/plan/market?mint=${unknown}`, { cookie });
    expect(u.status).toBe(404);
    expect(u.body.error).toBe("CoinGecko doesn't know this token, so there's no market to show.");
    for (let i = 0; i < MARKET_PANELS_PER_HOUR; i++) {
      const mint = addr(`mint:panel-${i}`);
      world.addMarket({ mint, symbol: `P${i}`, priceUsd: 1 + i, reserveUsd: 100_000, topPool: POOL });
      const r = await chief.call(`/api/plan/market?mint=${mint}`, { cookie });
      expect(r.status, `${i}: ${JSON.stringify(r.body)}`).toBe(200);
    }
    const mint = addr("mint:panel-over");
    world.addMarket({ mint, symbol: "OVER", priceUsd: 1, reserveUsd: 100_000, topPool: POOL });
    const over = await chief.call<{ error: string }>(`/api/plan/market?mint=${mint}`, { cookie });
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(over.body.error).toMatch(/^You've looked at 30 new tokens this hour/);
    // A token already looked at still shows (saved, uncounted).
    expect((await chief.call<MarketPanel>(`/api/plan/market?mint=${BREAKOUT_MINT}`, { cookie })).body.saved).toBe(true);
  });

  it("only for Set your plan: a wallet plans aren't open to is refused; a new read needs the plan's acceptance (saved ones show)", async () => {
    // Plans open only to someone else: refused, saved or not.
    const other = await startChief(world, { secrets: { FOLLOW_FAKE_CHAIN: "1", PLAN_KEY_WRAP: testWrapSecret(), PLAN_OPEN: addr("someone-else") } });
    try {
      const key = await newKey();
      const { cookie } = await other.signIn(key);
      const mark = world.mark();
      const r = await panel(BREAKOUT_MINT, cookie, undefined, other);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe("The market panel is part of Set your plan, which isn't open to this wallet yet.");
      expect(world.since(mark, "coingecko")).toHaveLength(0);
    } finally {
      await other.close();
    }
    // Plans open, warning not accepted: a saved token shows; a new one waits for the acceptance.
    const key = await newKey();
    const { cookie } = await chief.signIn(key);
    expect((await panel(BREAKOUT_MINT, cookie)).body.saved).toBe(true);
    const mint = addr("mint:gate-new");
    world.addMarket({ mint, symbol: "GATE", priceUsd: 1, reserveUsd: 100_000, topPool: POOL });
    const before = world.mark();
    const r = await panel(mint, cookie);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("Accept your plan's warning first; tokens already looked at still show.");
    expect(world.since(before, "coingecko")).toHaveLength(0);
    await acceptPlan(cookie);
    expect((await panel(mint, cookie)).status).toBe(200);
  });

  it(`a network may look at ${MARKET_PANELS_PER_NETWORK_HOUR} new tokens an hour, every wallet on it together; another network is unaffected`, async () => {
    const ip = "203.0.113.77";
    const wallets: string[] = [];
    for (let w = 0; w < 3; w++) {
      const key = await newKey();
      const { cookie } = await chief.signIn(key);
      await acceptPlan(cookie);
      wallets.push(cookie);
    }
    let n = 0;
    const fresh = () => {
      const mint = addr(`mint:net-${n++}`);
      world.addMarket({ mint, symbol: `N${n}`, priceUsd: 1, reserveUsd: 100_000, topPool: POOL });
      return mint;
    };
    // Two wallets use the network's hour (30 each, their own limit).
    for (const cookie of wallets.slice(0, 2)) for (let i = 0; i < MARKET_PANELS_PER_HOUR; i++) expect((await panel(fresh(), cookie, ip)).status).toBe(200);
    // A third wallet on the same network: refused, said plainly, with Retry-After.
    const over = await panel(fresh(), wallets[2]!, ip);
    expect(over.status).toBe(429);
    expect(over.body.error).toBe("Your network has looked at many new tokens this hour; tokens already looked at still show. More at the top of the hour.");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    // The same wallet from another network: fine (its own hour wasn't taken by the refusal).
    expect((await panel(fresh(), wallets[2]!, "198.51.100.9")).status).toBe(200);
  });

  // Last in the file: it uses up the day's CoinGecko budget for everything after it.
  it("with the day's CoinGecko budget used up, a new panel is refused plainly and the wallet's use given back; saved ones still show", async () => {
    const key = await newKey();
    const { cookie } = await chief.signIn(key);
    await acceptPlan(cookie);
    const b = await chief.budget();
    const u = (await b.usage()).coingecko_credits;
    await b.record("coingecko_credits", u.cap - u.spent);
    const mint = addr("mint:panel-budget");
    world.addMarket({ mint, symbol: "BUD", priceUsd: 1, reserveUsd: 100_000, topPool: POOL });
    const before = world.mark();
    const r = await chief.call<{ error: string }>(`/api/plan/market?mint=${mint}`, { cookie });
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("CoinGecko's daily allowance is used up, so the market panel is off until 00:00 UTC. Your rules and trades are not affected.");
    expect(world.since(before, "coingecko")).toHaveLength(0);
    // Given back: the wallet's hourly count of new tokens is still 0.
    const ns = (await chief.mf.getDurableObjectNamespace("SharedCache")) as unknown as DurableObjectNamespace;
    const shard = ns.get(ns.idFromName(shardOf(key.address))) as unknown as { countRead(keys: string[]): Promise<number[]> };
    const hour = Math.floor(Date.now() / 3600_000) * 3600_000;
    expect(await shard.countRead([`market-panel:${key.address}:${hour}`])).toEqual([0]);
    expect((await chief.call<MarketPanel>(`/api/plan/market?mint=${BREAKOUT_MINT}`, { cookie })).body.saved).toBe(true);
  });

  // After the budget test: the panels' own daily allowance, used up, refuses before the day's budget is even asked.
  it("the panels' own daily allowance used up: a new panel is refused plainly and the wallet's and network's uses given back", async () => {
    const key = await newKey();
    const { cookie } = await chief.signIn(key);
    await acceptPlan(cookie);
    const ns = (await chief.mf.getDurableObjectNamespace("Budget")) as unknown as DurableObjectNamespace;
    const budget = ns.get(ns.idFromName("global")) as unknown as { takeShare(name: string, n: number, cap: number): Promise<boolean> };
    while (await budget.takeShare("market_panel", MARKET_PANEL_CREDITS, MARKET_PANEL_DAILY_CREDITS));
    const mint = addr("mint:allowance-out");
    world.addMarket({ mint, symbol: "OUT", priceUsd: 1, reserveUsd: 100_000, topPool: POOL });
    const ip = "192.0.2.55";
    const before = world.mark();
    const r = await panel(mint, cookie, ip);
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("The market panel has used today's allowance; it comes back at 00:00 UTC. Tokens already looked at still show, and your rules and trades are not affected.");
    expect(world.since(before, "coingecko")).toHaveLength(0);
    const hour = Math.floor(Date.now() / 3600_000) * 3600_000;
    const read = async (id: string, k: string) => {
      const shards = (await chief.mf.getDurableObjectNamespace("SharedCache")) as unknown as DurableObjectNamespace;
      return (shards.get(shards.idFromName(shardOf(id))) as unknown as { countRead(keys: string[]): Promise<number[]> }).countRead([k]);
    };
    expect(await read(key.address, `market-panel:${key.address}:${hour}`)).toEqual([0]);
    expect(await read(`v4:${ip}`, `market-panel-net:v4:${ip}:${hour}`)).toEqual([0]);
  });
});
