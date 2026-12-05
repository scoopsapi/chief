// Per-person limits and the shared budget, in the real Worker (src/worker/limits.ts). A person is the signed-in wallet,
// or else their network (CF-Connecting-IP; the harness gives every request its own unless a test names one). Uses are
// counted in fixed windows; a refusal is a 429 with Retry-After and the limit in the shape GET /api/limits shows. The
// runtime's clock can't be moved, so "the last use" is reached through the counter itself (harness useUp) and a window's
// end is shown by a counter whose time has passed.
import { afterAll, beforeAll, describe, it } from "vitest";
import { USDC_MINT } from "../../src/core/jupiter";
import { counterKey, LIMITS, NEW_AGENTS_PER_DAY, NEW_WALLETS_PER_NETWORK, VISITOR_SHARE, windowOf, type LimitKey, type LimitStatus, type Who } from "../../src/worker/limits";
import { startChief, type Chief, type Res } from "./support/harness";
import { newKey } from "./support/keys";
import { JUP_PRICE, standardWallet } from "./support/wallets";
import { JUP_MINT, jupiterRoute, World } from "./support/world";

type LimitsBody = { who: Who; limits: LimitStatus[]; budget: { usedUp: string[]; resetsAt: string; visitors: { usedShare: number; share: number; open: boolean }; newAgents: { left: number; limit: number; resetsAt: string } } };
type Refusal = { error: string; limit?: LimitStatus; budget?: LimitsBody["budget"] | { usedUp: true; resetsAt: string } };

let n = 0;
/** A network of its own for one test (198.51.100.0/24 is set aside for documentation). */
const ip = () => `198.51.${100 + (Math.floor(++n / 250) % 50)}.${(n % 250) + 1}`;
const hdr = (a: string) => ({ "cf-connecting-ip": a });

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const limitsFor = (o: { ip?: string; cookie?: string } = {}) => chief.call<LimitsBody>("/api/limits", { cookie: o.cookie, headers: o.ip ? hdr(o.ip) : undefined });
const used = async (key: LimitKey, o: { ip?: string; cookie?: string }) => (await limitsFor(o)).body.limits.find((l) => l.key === key)?.used;
const peek = (address: string, o: { ip?: string; cookie?: string } = {}) => chief.call<{ started: boolean; agentName: string } & Refusal>("/api/peek", { method: "POST", body: { address }, cookie: o.cookie, headers: o.ip ? hdr(o.ip) : undefined });

/** Uses up all but `leave` of a limit for this person (id: "w:<wallet>" or the network key "v4:<ip>"). */
async function useAllBut(key: LimitKey, who: Who, id: string, leave: number) {
  const rule = LIMITS[who][key]!;
  const { start, end } = windowOf(rule.window);
  await chief.useUp(counterKey(key, id, start), rule.limit, end, rule.limit - leave);
}

/** A 429 carries Retry-After (seconds to the reset, within the window) and the limit as /api/limits shows it. */
function expectLimitRefusal(expect: import("vitest").ExpectStatic, r: Res<Refusal>, key: LimitKey, limit: number) {
  expect(r.status, JSON.stringify(r.body)).toBe(429);
  const l = r.body.limit!;
  expect(l).toMatchObject({ key, used: limit, limit });
  const wait = Number(r.headers.get("retry-after"));
  const toReset = (Date.parse(l.resetsAt) - Date.now()) / 1000;
  expect(wait).toBeGreaterThan(0);
  expect(Math.abs(wait - toReset)).toBeLessThan(5);
  expect(wait).toBeLessThanOrEqual(l.window === "hour" ? 3600 : 86400);
  expect(Date.parse(l.resetsAt)).toBe(windowOf(l.window).end);
}

describe.concurrent("looks at wallets, without signing in", () => {
  it("count per person, not per looked-at address; another network is not affected; a refusal costs nothing", async ({ expect }) => {
    const me = ip();
    const wallets = await Promise.all([0, 1, 2].map(async () => (await newKey()).address));
    for (const w of wallets) await standardWallet(world, w);
    await useAllBut("looks", "visitor", `v4:${me}`, 2);
    // Two different wallets: two looks, both run.
    expect((await peek(wallets[0], { ip: me })).body.started).toBe(true);
    expect((await peek(wallets[1], { ip: me })).body.started).toBe(true);
    expect(await used("looks", { ip: me })).toBe(5);
    // A third, never looked at by anyone: refused, because this person used theirs, and nothing reached outside.
    const m = world.mark();
    const refused = await peek(wallets[2], { ip: me });
    expectLimitRefusal(expect, refused, "looks", 5);
    expect(world.since(m)).toEqual([]);
    // Run now on someone else's wallet is a look too.
    expectLimitRefusal(expect, await chief.call("/api/agent/run-now", { method: "POST", body: { wallet: wallets[2] }, headers: hdr(me) }), "looks", 5);
    // Someone else, on another network, still looks at it.
    expect((await peek(wallets[2], { ip: ip() })).body.started).toBe(true);
  });

  it("a look that starts no run (the wallet's own 2-minute gap) is given back", async ({ expect }) => {
    const me = ip();
    const w = (await newKey()).address;
    await standardWallet(world, w);
    expect((await peek(w, { ip: me })).body.started).toBe(true);
    expect(await used("looks", { ip: me })).toBe(1);
    const again = await peek(w, { ip: me });
    expect(again.status).toBe(200);
    expect(again.body.started).toBe(false);
    expect(await used("looks", { ip: me })).toBe(1);
  });

  it("IPv6 addresses in one /64 are one person", async ({ expect }) => {
    await useAllBut("looks", "visitor", "v6:2001:db8:aa:1::/64", 0);
    const w = (await newKey()).address;
    expectLimitRefusal(expect, await peek(w, { ip: "2001:db8:aa:1:1111:2222:3333:4444" }), "looks", 5);
    expectLimitRefusal(expect, await peek(w, { ip: "2001:db8:aa:1::9" }), "looks", 5);
  });

  it("a counter from a window that has ended counts for nothing (the count starts again at the window's end)", async ({ expect }) => {
    const me = ip();
    const { start } = windowOf("hour");
    // The counter for this hour, but with its time already up: as at the top of the next hour.
    await chief.useUp(counterKey("looks", `v4:${me}`, start), 5, Date.now() - 1, 5);
    expect(await used("looks", { ip: me })).toBe(0);
    const w = (await newKey()).address;
    await standardWallet(world, w);
    expect((await peek(w, { ip: me })).body.started).toBe(true);
    expect(await used("looks", { ip: me })).toBe(1);
  });
});

describe.concurrent("signed in", () => {
  it("looks count for the wallet, whatever network it comes from; Run now on your own wallet is its own count", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const other = (await newKey()).address;
    await standardWallet(world, other);
    await useAllBut("looks", "wallet", `w:${key.address}`, 1);
    expect((await peek(other, { cookie, ip: ip() })).body.started).toBe(true);
    // The last look was used from one network; from another, the same wallet is still out.
    expectLimitRefusal(expect, await peek((await newKey()).address, { cookie, ip: ip() }), "looks", 20);
    // Run now on your own wallet is counted apart, and still open.
    expect(await used("run_now", { cookie })).toBe(0);
    await chief.ageLastRun(key.address);
    const run = await chief.call<{ started: boolean }>("/api/agent/run-now", { method: "POST", body: {}, cookie });
    expect(run.body.started).toBe(true);
    expect(await used("run_now", { cookie })).toBe(1);
    await useAllBut("run_now", "wallet", `w:${key.address}`, 0);
    await chief.ageLastRun(key.address);
    expectLimitRefusal(expect, await chief.call("/api/agent/run-now", { method: "POST", body: {}, cookie }), "run_now", 10);
  });

  it("Why? counts a fresh look only; an answer still fresh is given back", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const ask = () => chief.call<{ ok: boolean; fresh?: boolean; reason?: string } & Refusal>("/api/why", { method: "POST", body: { wallet: key.address, mint: JUP_MINT }, cookie });
    const first = await ask();
    expect(first.body, JSON.stringify(first.body)).toMatchObject({ ok: true, fresh: true });
    expect(await used("why", { cookie })).toBe(1);
    const second = await ask();
    expect(second.body).toMatchObject({ ok: true, fresh: false });
    expect(await used("why", { cookie })).toBe(1);
    await useAllBut("why", "wallet", `w:${key.address}`, 0);
    expectLimitRefusal(expect, await ask(), "why", 30);
  });

  it("order previews: counted per wallet a day; saving words already previewed is not counted again", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const text = "Keep at least 1 SOL for fees";
    const p = await chief.post<{ ok: boolean; previewId?: string }>("/api/orders/preview", { text }, cookie);
    expect(p.status).toBeLessThan(429);
    expect(await used("order_preview", { cookie })).toBe(1);
    if (p.body.previewId) {
      await chief.post("/api/orders", { text, previewId: p.body.previewId }, cookie);
      expect(await used("order_preview", { cookie })).toBe(1);
    }
    // Saving without a stored preview reads the words again: that is one more.
    await chief.post("/api/orders", { text: "Tell me if JUP drops below $0.10" }, cookie);
    expect(await used("order_preview", { cookie })).toBe(2);
    await useAllBut("order_preview", "wallet", `w:${key.address}`, 0);
    expectLimitRefusal(expect, await chief.call("/api/orders/preview", { method: "POST", body: { text }, cookie }), "order_preview", 20);
    expectLimitRefusal(expect, await chief.call("/api/orders", { method: "POST", body: { text: "Tell me if JUP drops below $0.05" }, cookie }), "order_preview", 20);
  });
});

describe.concurrent("trade quotes and card builds are counted, per person and against the day's budget", () => {
  async function quoteSetup() {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie, state } = await chief.signInAndFirstRun(key);
    const raw = 10_000_000n;
    const { answer, tables } = await jupiterRoute(key.address, JUP_MINT, USDC_MINT, raw, BigInt(Math.floor(10 * JUP_PRICE * 1e6)));
    Object.assign(world.lookupTables, tables);
    const before = world.jupiter;
    world.jupiter = (q) => (q.get("inputMint") === JUP_MINT && q.get("taker") === key.address && q.get("amount") === raw.toString() ? answer : before(q));
    const quote = () => chief.call<Refusal & { tradeId?: string }>("/api/trade/quote", { method: "POST", body: { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie });
    return { key, cookie, state, quote };
  }

  it("a quote takes one use and records its CoinGecko and Helius reads; the last use, then a 429", async ({ expect }) => {
    const { key, cookie, quote } = await quoteSetup();
    const m = world.mark();
    const q = await quote();
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(await used("trade_quote", { cookie })).toBe(1);
    // What it read is in the budget ledger: its Helius calls in the log plus the RPC estimate, at the least.
    expect(world.since(m, "helius").length).toBeGreaterThan(0);
    await useAllBut("trade_quote", "wallet", `w:${key.address}`, 0);
    expectLimitRefusal(expect, await quote(), "trade_quote", 30);
  });

  it("a card build takes one use; a build refused before reading anything is given back", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie, state } = await chief.signInAndFirstRun(key);
    const card = state.cards.find((c) => c.status === "open" && c.action.type !== "none")!;
    const b = await chief.post(`/api/cards/${card.id}/build`, {}, cookie);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(await used("card_build", { cookie })).toBe(1);
    expect((await chief.post(`/api/cards/no-such-card/build`, {}, cookie)).status).toBe(404);
    expect(await used("card_build", { cookie })).toBe(1);
    await useAllBut("card_build", "wallet", `w:${key.address}`, 0);
    expectLimitRefusal(expect, await chief.call(`/api/cards/${card.id}/build`, { method: "POST", body: {}, cookie }), "card_build", 30);
  });
});

describe("the receipt check", () => {
  it("is counted per person, spends one Helius credit through the budget, and is refused plainly when Helius is used up", async ({ expect }) => {
    const me = ip();
    const sig = "1".repeat(88);
    const b = await chief.budget();
    const before = (await b.usage()).helius_credits.spent;
    const vBefore = (await b.usageFor("visitor")).helius_credits ?? 0;
    const r = await chief.call<{ error?: string }>(`/api/tx/${sig}/memo`, { headers: hdr(me) });
    expect(r.status).toBe(404); // not a transaction the fake chain knows
    expect(await used("receipt", { ip: me })).toBe(1);
    expect((await b.usage()).helius_credits.spent).toBe(before + 1);
    expect((await b.usageFor("visitor")).helius_credits).toBe(vBefore + 1);
    await useAllBut("receipt", "visitor", `v4:${me}`, 0);
    const m = world.mark();
    expectLimitRefusal(expect, await chief.call(`/api/tx/${sig}/memo`, { headers: hdr(me) }), "receipt", 30);
    expect(world.since(m)).toEqual([]);
  });
});

describe("GET /api/limits", () => {
  it("lists a visitor's and a wallet's own limits, in the numbers the server enforces", async ({ expect }) => {
    const me = ip();
    const v = (await limitsFor({ ip: me })).body;
    expect(v.who).toBe("visitor");
    expect(v.limits.map((l) => l.key).sort()).toEqual([...Object.keys(LIMITS.visitor), "new_wallets"].sort());
    for (const l of v.limits) {
      const rule = l.key === "new_wallets" ? NEW_WALLETS_PER_NETWORK : LIMITS.visitor[l.key]!;
      expect(l).toMatchObject({ used: 0, limit: rule.limit, window: rule.window, resetsAt: new Date(windowOf(rule.window).end).toISOString() });
    }
    const key = await newKey();
    const { cookie } = await chief.signIn(key, "siws", me);
    const w = (await limitsFor({ cookie, ip: me })).body;
    expect(w.who).toBe("wallet");
    expect(w.limits.map((l) => l.key).sort()).toEqual([...Object.keys(LIMITS.wallet), "new_wallets"].sort());
    expect(w.limits.find((l) => l.key === "new_wallets")?.used).toBe(1); // the sign-in just now, from this network
    // At the limit /api/limits says so, and the server refuses the next one.
    await useAllBut("why", "wallet", `w:${key.address}`, 0);
    expect((await limitsFor({ cookie })).body.limits.find((l) => l.key === "why")).toMatchObject({ used: 30, limit: 30 });
    expectLimitRefusal(expect, await chief.call("/api/why", { method: "POST", body: { wallet: key.address, mint: JUP_MINT }, cookie }), "why", 30);
  });
});

// These change the shared budget and the day's new-agent count, so they run one after another, after everything else.
describe("the shared budget and sign-in caps", () => {
  it("anonymous looks stop at their share of the day while a signed-in owner still looks and runs", async ({ expect }) => {
    const owner = await newKey();
    await standardWallet(world, owner.address);
    const { cookie } = await chief.signInAndFirstRun(owner);
    const w = (await newKey()).address;
    await standardWallet(world, w);
    const b = await chief.budget();
    // A visitor's look is recorded against the visitors' share.
    const v0 = await b.usageFor("visitor");
    expect((await peek(w, { ip: ip() })).body.started).toBe(true);
    const v1 = await b.usageFor("visitor");
    expect(v1.coingecko_credits + v1.helius_credits).toBeGreaterThan(v0.coingecko_credits + v0.helius_credits);
    // Visitors reach their share of CoinGecko's cap.
    const cap = (await b.usage()).coingecko_credits.cap;
    await b.recordFor("visitor", "coingecko_credits", cap * VISITOR_SHARE - v1.coingecko_credits);
    const view = (await limitsFor({ ip: ip() })).body.budget;
    expect(view.visitors).toMatchObject({ share: 0.4, open: false });
    const other = (await newKey()).address;
    await standardWallet(world, other);
    const m = world.mark();
    const refused = await peek(other, { ip: ip() });
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatch(/share of today's budget \(40%\)/);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await chief.call<Refusal>("/api/why", { method: "POST", body: { wallet: w, mint: JUP_MINT }, headers: hdr(ip()) })).status).toBe(429);
    expect(world.since(m)).toEqual([]);
    // The signed-in owner still looks at that wallet, and still runs their own.
    expect((await peek(other, { cookie })).body.started).toBe(true);
    await chief.ageLastRun(owner.address);
    expect((await chief.call<{ started: boolean }>("/api/agent/run-now", { method: "POST", body: {}, cookie })).body.started).toBe(true);
  });

  it("when CoinGecko's day is used up, quotes are refused plainly with when it starts again, and nothing is read", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const b = await chief.budget();
    const u = await b.usage();
    await b.record("coingecko_credits", u.coingecko_credits.cap - u.coingecko_credits.spent);
    const m = world.mark();
    const q = await chief.call<Refusal>("/api/trade/quote", { method: "POST", body: { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: "10000000" }, cookie });
    expect(q.status).toBe(503);
    expect(q.body.error).toMatch(/today's CoinGecko budget, shared by everyone\. It starts again at 00:00 UTC/);
    expect(Number(q.headers.get("retry-after"))).toBeGreaterThan(0);
    const card = (await chief.state(key.address)).cards.find((c) => c.status === "open" && c.action.type !== "none")!;
    expect((await chief.call(`/api/cards/${card.id}/build`, { method: "POST", body: {}, cookie })).status).toBe(503);
    expect(world.since(m)).toEqual([]);
    expect(await used("trade_quote", { cookie })).toBe(0); // refused uses are given back
    expect((await limitsFor({ cookie })).body.budget.usedUp).toContain("coingecko_credits");
  });

  it("at most 5 new wallets a day from one network; a wallet seen before still signs in", async ({ expect }) => {
    const net = ip();
    for (let i = 0; i < NEW_WALLETS_PER_NETWORK.limit; i++) {
      const r = await chief.trySignIn(await newKey(), "siws", net);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const sixth = await newKey();
    const refused = await chief.trySignIn(sixth, "siws", net);
    expectLimitRefusal(expect, refused as Res<Refusal>, "new_wallets", 5);
    expect(refused.setCookie).toBeNull();
    expect(await used("new_wallets", { ip: net })).toBe(5);
    // From elsewhere the sixth signs in; then from this network again, as a wallet seen before.
    expect((await chief.trySignIn(sixth, "siws", ip())).status).toBe(200);
    expect((await chief.trySignIn(sixth, "siws", net)).status).toBe(200);
  });

  it("a set number of new agents a day for everyone; when they are gone, the network's use is given back", async ({ expect }) => {
    const view = (await limitsFor()).body.budget.newAgents;
    expect(view.limit).toBe(NEW_AGENTS_PER_DAY);
    const { start, end } = windowOf("day");
    await chief.useUp(counterKey("new_wallets", "everyone", start), NEW_AGENTS_PER_DAY, end, view.left - 1);
    expect((await chief.trySignIn(await newKey(), "siws", ip())).status).toBe(200);
    expect((await limitsFor()).body.budget.newAgents.left).toBe(0);
    const net = ip();
    const r = await chief.trySignIn(await newKey(), "siws", net);
    expect(r.status).toBe(429);
    expect((r.body as unknown as Refusal & { everyone: boolean }).everyone).toBe(true);
    expect(r.body.error).toMatch(/started all 50 new agents it can today/);
    expect(await used("new_wallets", { ip: net })).toBe(0);
  });
});

describe("the watcher's 100 shared slots", () => {
  let own: Chief;
  const w2 = new World();
  beforeAll(async () => {
    own = await startChief(w2);
  });
  afterAll(() => own?.close());

  it("wallets that signed in once and never came back can't crowd out a returning owner's price alerts", async ({ expect }) => {
    const watcher = await own.watcher();
    // Ten throwaway wallets, each reporting ten tokens worth watching, last visited a day ago: the list is full.
    const dayAgo = Date.now() - 24 * 3600_000;
    for (let i = 0; i < 10; i++) {
      const tokens = Array.from({ length: 10 }, (_, j) => ({ mint: fakeMint(`idle-${i}-${j}`), symbol: `I${i}${j}` }));
      expect((await watcher.track(`idle-wallet-${i}`, tokens, dayAgo + i)).tokens).toBe(10);
    }
    // A real owner signs in: their first run reports their holdings with their visit, and they are watched.
    const key = await newKey();
    await standardWallet(w2, key.address);
    const { cookie } = await own.signInAndFirstRun(key);
    const s = await own.call<{ tokens: number; mode: string }>(`/api/watch/status?wallet=${key.address}`, { cookie });
    expect(s.body.tokens).toBeGreaterThan(0);
    expect(s.body.mode).not.toBe("off");
    // The oldest idle wallet gave way; the newest idle ones are still watched.
    expect((await watcher.status("idle-wallet-0")).tokens).toBeLessThan(10);
    expect((await watcher.status("idle-wallet-9")).tokens).toBe(10);
  });
});

/** A made-up token address for the watcher test (it only needs to be distinct). */
function fakeMint(label: string): string {
  return label.padEnd(32, "x");
}
