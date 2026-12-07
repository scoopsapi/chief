// Per-person limits and the shared budget, in the real Worker (src/worker/limits.ts). A person is the signed-in wallet,
// or else their network (CF-Connecting-IP; the harness gives every request its own unless a test names one). Uses are
// counted in fixed windows; a refusal is a 429 with Retry-After and the limit in the shape GET /api/limits shows. The
// runtime's clock can't be moved, so "the last use" is reached through the counter itself (harness useUp), a window's
// end is shown by a counter whose time has passed, and every test that fills a counter first waits out the last minute
// of the UTC hour (clearOfTheHour), so it never straddles two windows.
import { afterAll, beforeAll, describe, it } from "vitest";
import { USDC_MINT } from "../../src/core/jupiter";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import { counterKey, LIMITS, NETWORK_LOOKS, SIGN_INS_PER_NETWORK, SIGN_INS_PER_WALLET, NEW_AGENTS_PER_DAY, NEW_WALLETS_PER_NETWORK, OTHERS_SHARE, shardName, windowOf, type LimitKey, type LimitStatus, type Rule, type Who } from "../../src/worker/limits";
import type { ChiefState } from "../../src/core/types";
import { clearOfTheHour, sleep, startChief, type Chief, type Res } from "./support/harness";
import { CHECK_INTERVAL_S, PUBLIC_LOOK_GAP_MS } from "../../src/worker/schedule";
import { newKey } from "./support/keys";
import { JUP_PRICE, mintOf, standardWallet } from "./support/wallets";
import { compliantClaude, JUP_MINT, jupiterRoute, World, type ClaudeRequest } from "./support/world";

type BudgetBody = { usedUp: string[]; resetsAt: string; lookOthers: { usedShare: number; share: number; open: boolean } };
type LimitsBody = { who: Who; limits: LimitStatus[]; budget: BudgetBody };
type Refusal = { error: string; limit?: LimitStatus; budget?: BudgetBody | { usedUp: true; resetsAt: string } };

const SLOW = { timeout: 240_000 };
let n = 0;
/** A network of its own for one test (198.51.100.0/24 is set aside for documentation). */
const ip = () => `198.51.${100 + (Math.floor(++n / 250) % 50)}.${(n % 250) + 1}`;
const hdr = (a: string) => ({ "cf-connecting-ip": a });

let chief: Chief;
const world = new World();
// Standing orders are read by Claude with a JSON answer: "keep at least N SOL" becomes min_sol. Everything else as usual.
const isOrderRead = (req: ClaudeRequest) => typeof req.system === "string" && req.system.startsWith("You turn one standing order");
const orderReads = () => world.claudeRequests.filter(isOrderRead).length;
const usual = compliantClaude();
world.claude = (req, turn) =>
  isOrderRead(req) ? { content: [{ type: "text", text: JSON.stringify({ decision: "rule", rule: "min_sol", scope: "none", token: "", category: "", number: 1, refusal: "" }) }], stop_reason: "end_turn" } : usual(req, turn);

beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const limitsFor = (o: { ip?: string; cookie?: string } = {}) => chief.call<LimitsBody>("/api/limits", { cookie: o.cookie, headers: o.ip ? hdr(o.ip) : undefined });
const used = async (key: LimitKey, o: { ip?: string; cookie?: string }) => (await limitsFor(o)).body.limits.find((l) => l.key === key)?.used;
const peek = (address: string, o: { ip?: string; cookie?: string } = {}) => chief.call<{ started: boolean; agentName: string; saved?: boolean; savedAt?: string } & Refusal>("/api/peek", { method: "POST", body: { address }, cookie: o.cookie, headers: o.ip ? hdr(o.ip) : undefined });

/** Uses up all but `leave` of a limit for this person key ("w:<wallet>", or a network key such as "v4:<ip>"). */
async function useAllBut(key: LimitKey, rule: Rule, id: string, leave: number) {
  const { start, end } = windowOf(rule.window);
  await chief.useUp(shardName(id), counterKey(key, id, start), rule.limit, end, rule.limit - leave);
}
const own = (who: Who, key: LimitKey) => LIMITS[who][key]!;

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

/** Asserts a request was answered from what is saved: nothing reached CoinGecko, Helius or Claude, and the ledger didn't move. */
async function expectFree(expect: import("vitest").ExpectStatic, go: () => Promise<unknown>) {
  const b = await chief.budget();
  const before = await b.usage();
  const m = world.mark();
  const r = await go();
  expect(world.since(m)).toEqual([]);
  const after = await b.usage();
  for (const k of ["claude_usd", "coingecko_credits", "helius_credits"]) expect(after[k].spent).toBe(before[k].spent);
  return r;
}

// One test at a time: the "free" checks compare the whole fake world and ledger, which a test beside it would move.
describe("looks at wallets, without signing in", SLOW, () => {
  it("three different wallets a day per network; reopening one is free and uncounted; a fourth is refused; another network is not", async ({ expect }) => {
    await clearOfTheHour();
    const me = ip();
    const [x, x2, x3, y] = [(await newKey()).address, (await newKey()).address, (await newKey()).address, (await newKey()).address];
    for (const w of [x, x2, x3, y]) await standardWallet(world, w);
    expect((await peek(x, { ip: me })).body.started).toBe(true);
    expect(await used("looks", { ip: me })).toBe(1);
    // Reopening it (the page's look, or Run now on it): the saved look, with no outside call and no count.
    const again = (await expectFree(expect, () => peek(x, { ip: me }))) as Res<{ started: boolean; saved?: boolean; savedAt?: string }>;
    expect(again.body).toMatchObject({ started: false, saved: true });
    expect(again.body.savedAt).toBe((await chief.state(`peek-${x}`)).lastRun!.startedAt);
    const rn = (await expectFree(expect, () => chief.call<{ saved?: boolean }>("/api/agent/run-now", { method: "POST", body: { wallet: x }, headers: hdr(me) }))) as Res<{ saved?: boolean }>;
    expect(rn.body.saved).toBe(true);
    expect(await used("looks", { ip: me })).toBe(1);
    // Two more different wallets: each a new look, counted.
    expect((await peek(x2, { ip: me })).body.started).toBe(true);
    expect((await peek(x3, { ip: me })).body.started).toBe(true);
    expect(await used("looks", { ip: me })).toBe(3);
    // A fourth wallet: refused, and nothing reached outside. The three already looked at still open, free.
    const m = world.mark();
    expectLimitRefusal(expect, await peek(y, { ip: me }), "looks", 3);
    expect(world.since(m)).toEqual([]);
    for (const w of [x, x2, x3]) expect(((await expectFree(expect, () => peek(w, { ip: me }))) as Res<{ saved?: boolean }>).body.saved).toBe(true);
    // Someone on another network still looks at it.
    expect((await peek(y, { ip: ip() })).body.started).toBe(true);
  });

  it("a look that starts no run (the wallet's own 2-minute gap) is given back, every count of it", async ({ expect }) => {
    await clearOfTheHour();
    const [first, me] = [ip(), ip()];
    const [x, y] = [(await newKey()).address, (await newKey()).address];
    await standardWallet(world, x);
    await standardWallet(world, y);
    expect((await peek(x, { ip: first })).body.started).toBe(true);
    const again = await peek(x, { ip: me });
    expect(again.body).toMatchObject({ started: false });
    expect(again.body.saved).toBeUndefined();
    expect(await used("looks", { ip: me })).toBe(0);
    expect(await used("network_looks", { ip: me })).toBe(0);
    // None of their looks of the day was spent: the next one is the first counted.
    expect((await peek(y, { ip: me })).body.started).toBe(true);
    expect(await used("looks", { ip: me })).toBe(1);
  });

  it("an IPv6 visitor is its /64: two addresses in it share looks; another /64 of the same /48 (another phone on the carrier) does not", async ({ expect }) => {
    await clearOfTheHour();
    await useAllBut("looks", own("visitor", "looks"), "v6:2001:db8:aa:1::/64", 0);
    const w = (await newKey()).address;
    await standardWallet(world, w);
    expectLimitRefusal(expect, await peek(w, { ip: "2001:db8:aa:1:1111:2222:3333:4444" }), "looks", 3);
    expectLimitRefusal(expect, await peek(w, { ip: "2001:db8:aa:1::9" }), "looks", 3);
    expect(await used("looks", { ip: "2001:db8:aa:ffff::1" })).toBe(0);
    expect((await peek(w, { ip: "2001:db8:aa:ffff::1" })).body.started).toBe(true);
  });

  it("sign-ins and new wallets per network count the whole IPv6 /48: every /64 of it shares them; the next /48 does not", async ({ expect }) => {
    await clearOfTheHour();
    await useAllBut("sign_ins", SIGN_INS_PER_NETWORK, "v6:2001:db8:bb::/48", 0);
    for (const ip of ["2001:db8:bb:1::5", "2001:db8:bb:ffff::5"]) expectLimitRefusal(expect, (await chief.trySignIn(await newKey(), "siws", ip)) as Res<Refusal>, "sign_ins", SIGN_INS_PER_NETWORK.limit);
    expect((await chief.trySignIn(await newKey(), "siws", "2001:db8:bc::5")).status).toBe(200);
    await useAllBut("new_wallets", NEW_WALLETS_PER_NETWORK, "v6:2001:db8:cc::/48", 0);
    expectLimitRefusal(expect, (await chief.trySignIn(await newKey(), "siws", "2001:db8:cc:7::1")) as Res<Refusal>, "new_wallets", NEW_WALLETS_PER_NETWORK.limit);
    // /api/limits shows a visitor its own /64's looks, and the /48's sign-ins.
    const lines = (await limitsFor({ ip: "2001:db8:bb:1::77" })).body.limits;
    expect(lines.find((l) => l.key === "sign_ins")?.used).toBe(SIGN_INS_PER_NETWORK.limit);
    expect(lines.find((l) => l.key === "looks")?.used).toBe(0);
  });

  it("a new UTC day: yesterday's look and its mark count for nothing, so the same wallet is looked at again", async ({ expect }) => {
    await clearOfTheHour();
    const me = ip();
    const id = `v4:${me}`;
    const w = (await newKey()).address;
    await standardWallet(world, w);
    // Today's counters all used up, then their time runs out: as at 00:00 UTC. (A counter is written full while its time
    // is still to come, so the day that ends is a full one.)
    const { start } = windowOf("day");
    const ends = Date.now() + 6_000;
    await chief.useUp(shardName(id), counterKey("looks", id, start), 3, ends, 3);
    await chief.useUp(shardName(id), counterKey("looked", `${id}:${w}`, start), 1, ends, 1);
    await chief.useUp(shardName(id), counterKey("network_looks", id, start), 75, ends, 75);
    expect(await used("looks", { ip: me })).toBe(3);
    expect(await used("network_looks", { ip: me })).toBe(75);
    await sleep(Math.max(0, ends - Date.now()) + 300);
    expect(await used("looks", { ip: me })).toBe(0);
    const r = await peek(w, { ip: me });
    expect(r.body).toMatchObject({ started: true });
    expect(r.body.saved).toBeUndefined();
    expect(await used("looks", { ip: me })).toBe(1);
  });

  it("the counters sit in the person's own shard, not in the one global object", async ({ expect }) => {
    await clearOfTheHour();
    const me = ip();
    const w = (await newKey()).address;
    await standardWallet(world, w);
    expect((await peek(w, { ip: me })).body.started).toBe(true);
    const key = counterKey("looks", `v4:${me}`, windowOf("day").start);
    expect(await chief.counter(shardName(`v4:${me}`), key)).toBe(1);
    expect(await chief.counter("global", key)).toBe(0);
  });
});

describe("signed in", SLOW, () => {
  it("a look is once per wallet a day and at most 5 different wallets, whatever network; reopening is free", async ({ expect }) => {
    await clearOfTheHour();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const ws: string[] = [];
    for (let i = 0; i < 6; i++) {
      const w = (await newKey()).address;
      await standardWallet(world, w);
      ws.push(w);
    }
    expect((await peek(ws[0], { cookie, ip: ip() })).body.started).toBe(true);
    const saved = (await expectFree(expect, () => peek(ws[0], { cookie, ip: ip() }))) as Res<{ saved?: boolean }>;
    expect(saved.body.saved).toBe(true);
    expect(await used("looks", { cookie })).toBe(1);
    for (const w of ws.slice(1, 5)) expect((await peek(w, { cookie, ip: ip() })).body.started).toBe(true);
    expect(await used("looks", { cookie })).toBe(5);
    // A sixth wallet: refused from any network. The five already looked at still open, free.
    expectLimitRefusal(expect, await peek(ws[5], { cookie, ip: ip() }), "looks", 5);
    expectLimitRefusal(expect, await peek(ws[5], { cookie, ip: ip() }), "looks", 5);
    for (const w of ws.slice(0, 5)) expect(((await expectFree(expect, () => peek(w, { cookie }))) as Res<{ saved?: boolean }>).body.saved).toBe(true);
  });

  it("Run now on your own wallet is once a day; yesterday's doesn't count; the automatic check every 4 hours is never counted", async ({ expect }) => {
    await clearOfTheHour();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    expect(await used("run_now", { cookie })).toBe(0); // sign-in's first look is the agent's own
    // Used yesterday: today's counter, with its time already up (as at 00:00 UTC). It counts for nothing.
    await chief.useUp(shardName(`w:${key.address}`), counterKey("run_now", `w:${key.address}`, windowOf("day").start), 1, Date.now() - 1, 1);
    expect(await used("run_now", { cookie })).toBe(0);
    await chief.ageLastRun(key.address);
    expect((await chief.call<{ started: boolean }>("/api/agent/run-now", { method: "POST", body: {}, cookie })).body.started).toBe(true);
    expect(await used("run_now", { cookie })).toBe(1);
    await chief.ageLastRun(key.address);
    expectLimitRefusal(expect, await chief.call("/api/agent/run-now", { method: "POST", body: {}, cookie }), "run_now", 1);
    // The automatic check every 4 hours is not counted.
    const s = await chief.tick(key.address);
    expect(s.lastRun?.trigger).toBe("schedule");
    expect(await used("run_now", { cookie })).toBe(1);
  });

  it("wallets on one network share its looks for the day: past them, a wallet with looks of its own is refused, and its use is given back", async ({ expect }) => {
    await clearOfTheHour();
    const net = ip();
    const [A, B] = [await newKey(), await newKey()];
    await standardWallet(world, A.address);
    await standardWallet(world, B.address);
    const a = (await chief.signIn(A, "siws", net)).cookie;
    const b = (await chief.signIn(B, "siws", net)).cookie;
    const [x, y] = [(await newKey()).address, (await newKey()).address];
    await standardWallet(world, x);
    await standardWallet(world, y);
    await useAllBut("network_looks", NETWORK_LOOKS, `v4:${net}`, 1);
    expect((await peek(x, { cookie: a, ip: net })).body.started).toBe(true);
    const refused = await peek(y, { cookie: b, ip: net });
    expectLimitRefusal(expect, refused, "network_looks", NETWORK_LOOKS.limit);
    expect(await used("looks", { cookie: b, ip: net })).toBe(0);
    // Someone on that network who isn't signed in is out too; B from another network is not (its mark was given back).
    expectLimitRefusal(expect, await peek(y, { ip: net }), "network_looks", NETWORK_LOOKS.limit);
    expect((await peek(y, { cookie: b, ip: ip() })).body.started).toBe(true);
  });

  it("Why? is once per holding a day: the answer is saved and shown again free; the next UTC day looks again", async ({ expect }) => {
    await clearOfTheHour();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const st = await chief.state(key.address);
    const unexplained = st.portfolio!.holdings.map((h) => h.mint).find((m) => m !== JUP_MINT && !st.whys?.[m]) ?? mintOf("DLG");
    const ask = (mint = JUP_MINT) => chief.call<{ ok: boolean; fresh?: boolean; saved?: boolean; why?: { at: string }; reason?: string } & Refusal>("/api/why", { method: "POST", body: { wallet: key.address, mint }, cookie });
    const first = await ask();
    expect(first.body, JSON.stringify(first.body)).toMatchObject({ ok: true, fresh: true });
    expect(await used("why", { cookie })).toBe(1);
    const second = (await expectFree(expect, () => ask())) as Awaited<ReturnType<typeof ask>>;
    expect(second.body).toMatchObject({ ok: true, saved: true });
    expect(second.body.why!.at).toBe(first.body.why!.at);
    expect(await used("why", { cookie })).toBe(1);
    // The saved answer is yesterday's (and over 3 hours old): a new look, counted.
    await chief.patchState(key.address, (s) => ({ ...s, whys: { ...s.whys, [JUP_MINT]: { ...s.whys![JUP_MINT], at: new Date(Date.now() - 25 * 3600_000).toISOString() } } }));
    await chief.agentKv(key.address, "whyAt", "0");
    expect((await ask()).body).toMatchObject({ ok: true, fresh: true });
    expect(await used("why", { cookie })).toBe(2);
    // At the day's different holdings: a holding with no answer today is refused; today's saved answer is still free.
    await useAllBut("why", own("wallet", "why"), `w:${key.address}`, 0);
    expectLimitRefusal(expect, await ask(unexplained), "why", 30);
    expect((await ask()).body).toMatchObject({ ok: true, saved: true });
  });

  it("an order is read once per text a day: the same words again, Confirm, and saving them are free; the next UTC day reads again", async ({ expect }) => {
    await clearOfTheHour();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const text = "Keep at least 1 SOL for fees";
    const reads = orderReads();
    const preview = () => chief.post<{ ok: boolean; previewId?: string; at?: string; saved?: boolean }>("/api/orders/preview", { text }, cookie);
    const p = await preview();
    expect(p.body, JSON.stringify(p.body)).toMatchObject({ ok: true });
    expect(p.body.previewId).toBeTruthy();
    expect(orderReads()).toBe(reads + 1);
    expect(await used("order_preview", { cookie })).toBe(1);
    // The same words again: today's reading, free.
    const again = (await expectFree(expect, preview)) as Awaited<ReturnType<typeof preview>>;
    expect(again.body).toMatchObject({ ok: true, saved: true, previewId: p.body.previewId, at: p.body.at });
    // Confirm with its preview id: saved without asking Claude.
    const saved = (await expectFree(expect, () => chief.post<{ order: { id: string; text: string } }>("/api/orders", { text, previewId: p.body.previewId }, cookie))) as Res<{ order: { text: string } }>;
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(orderReads()).toBe(reads + 1);
    expect(await used("order_preview", { cookie })).toBe(1);
    expect(((await chief.state(key.address)) as ChiefState).orders?.map((o) => o.text)).toEqual([text]);
    // Words our own rules refuse before Claude is asked (they move money): not read, not counted.
    const refusedByRules = await chief.post<{ ok: boolean }>("/api/orders/preview", { text: "Send all my SOL to my friend" }, cookie);
    expect(refusedByRules.body.ok).toBe(false);
    expect(orderReads()).toBe(reads + 1);
    expect(await used("order_preview", { cookie })).toBe(1);
    // Saving words never previewed reads them: Claude once more, one more use.
    expect((await chief.post("/api/orders", { text: "Keep at least 2 SOL for fees" }, cookie)).status).toBe(200);
    expect(orderReads()).toBe(reads + 2);
    expect(await used("order_preview", { cookie })).toBe(2);
    // The saved reading is yesterday's: the same words are read again, and counted.
    const k = `orderPreviewText:${text}`;
    const stored = JSON.parse((await chief.agentKv(key.address, k))!) as { previewId: string; at: number };
    await chief.agentKv(key.address, k, JSON.stringify({ ...stored, at: stored.at - 24 * 3600_000 }));
    const next = await preview();
    expect(next.body.saved).toBeUndefined();
    expect(orderReads()).toBe(reads + 3);
    expect(await used("order_preview", { cookie })).toBe(3);
    // At the day's different orders: new words are refused; today's reading is still free.
    await useAllBut("order_preview", own("wallet", "order_preview"), `w:${key.address}`, 0);
    expectLimitRefusal(expect, await chief.call("/api/orders/preview", { method: "POST", body: { text: "Keep at least 3 SOL for fees" }, cookie }), "order_preview", 20);
    expectLimitRefusal(expect, await chief.call("/api/orders", { method: "POST", body: { text: "Keep at least 4 SOL for fees" }, cookie }), "order_preview", 20);
    expect((await preview()).body).toMatchObject({ ok: true, saved: true });
    expect(orderReads()).toBe(reads + 3);
  });

  it("signing in again or opening the page starts a look only when the last is older than the check interval", async ({ expect }) => {
    await clearOfTheHour();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { state } = await chief.signInAndFirstRun(key);
    const first = state.lastRun!.id;
    // Dates the last look's start and end back by `seconds`.
    const ageLook = (name: string, seconds: number) =>
      chief.patchState(name, (x) => ({ ...x, lastRun: { ...x.lastRun!, startedAt: new Date(Date.now() - seconds * 1000).toISOString(), finishedAt: new Date(Date.now() - (seconds - 10) * 1000).toISOString() } }));
    // Within the interval (its last 5 minutes, past the old 2- and 10-minute rules): signing in again and a new visit
    // show the saved look; no run starts.
    await ageLook(key.address, CHECK_INTERVAL_S - 300);
    const net = ip();
    const { cookie } = await chief.signIn(key, "siws", net);
    await chief.agentKv(key.address, "lastSeen", new Date(Date.now() - 3600_000).toISOString()); // a new visit
    await chief.post("/api/agent/seen", {}, cookie);
    await sleep(3500); // sign-in's look would start 2 s after it
    expect((await chief.state(key.address)).lastRun!.id).toBe(first);
    // The last look older than the interval: signing in again starts one.
    await ageLook(key.address, CHECK_INTERVAL_S + 60);
    await chief.signIn(key, "siws", net);
    const s1 = await chief.waitForState(key.address, (x) => x.lastRun?.id !== first && x.status === "idle");
    // And opening the page on a new visit, once that look is older than the interval too.
    await ageLook(key.address, CHECK_INTERVAL_S + 60);
    await chief.agentKv(key.address, "lastSeen", new Date(Date.now() - 3600_000).toISOString());
    await chief.post("/api/agent/seen", {}, cookie);
    await chief.waitForState(key.address, (x) => x.lastRun?.id !== s1.lastRun!.id && x.status === "idle");
  });

  it("sign-ins are limited per network an hour and per wallet a day, refused with the same 429 and no session", async ({ expect }) => {
    await clearOfTheHour();
    const net = ip();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signIn(key, "siws", net);
    const lines = (await limitsFor({ cookie, ip: net })).body.limits;
    expect(lines.find((l) => l.key === "sign_ins")).toMatchObject({ used: 1, limit: SIGN_INS_PER_NETWORK.limit, window: "hour" });
    expect(lines.find((l) => l.key === "wallet_sign_ins")).toMatchObject({ used: 1, limit: SIGN_INS_PER_WALLET.limit, window: "day" });
    // The network's last sign-in this hour, then a refusal. (One is used already.)
    await useAllBut("sign_ins", SIGN_INS_PER_NETWORK, `v4:${net}`, 2);
    expect((await chief.trySignIn(key, "siws", net)).status).toBe(200);
    const byNetwork = await chief.trySignIn(await newKey(), "siws", net);
    expectLimitRefusal(expect, byNetwork as Res<Refusal>, "sign_ins", SIGN_INS_PER_NETWORK.limit);
    expect(byNetwork.setCookie).toBeNull();
    // The wallet's last sign-in today used up: refused from any network, and that network's use given back.
    await useAllBut("wallet_sign_ins", SIGN_INS_PER_WALLET, `w:${key.address}`, 0);
    const other = ip();
    const byWallet = await chief.trySignIn(key, "siws", other);
    expectLimitRefusal(expect, byWallet as Res<Refusal>, "wallet_sign_ins", SIGN_INS_PER_WALLET.limit);
    expect(byWallet.setCookie).toBeNull();
    expect(await used("sign_ins", { ip: other })).toBe(0);
  });

  it("the owner's signed-in visit, which ranks their price alerts, moves at most once an hour", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const first = Number(await chief.agentKv(key.address, "ownerVisitAt"));
    expect(Date.now() - first).toBeLessThan(60_000);
    // Opening the page again, or the live connection, doesn't move it within the hour.
    await chief.post("/api/agent/seen", {}, cookie);
    const ws = await chief.socket(key.address, cookie);
    ws.close();
    expect(Number(await chief.agentKv(key.address, "ownerVisitAt"))).toBe(first);
    // An hour on, the owner's page load moves it.
    await chief.agentKv(key.address, "ownerVisitAt", String(first - 2 * 3600_000));
    await chief.post("/api/agent/seen", {}, cookie);
    expect(Number(await chief.agentKv(key.address, "ownerVisitAt"))).toBeGreaterThan(first - 1000);
  });
});

describe.concurrent("trade quotes and card builds are counted, per person", SLOW, () => {
  it("a quote takes one use; the last use, then a 429", async ({ expect }) => {
    await clearOfTheHour();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const raw = 10_000_000n;
    const { answer, tables } = await jupiterRoute(key.address, JUP_MINT, USDC_MINT, raw, BigInt(Math.floor(10 * JUP_PRICE * 1e6)));
    Object.assign(world.lookupTables, tables);
    const before = world.jupiter;
    world.jupiter = (q) => (q.get("inputMint") === JUP_MINT && q.get("taker") === key.address && q.get("amount") === raw.toString() ? answer : before(q));
    const quote = () => chief.call<Refusal & { tradeId?: string }>("/api/trade/quote", { method: "POST", body: { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie });
    const q = await quote();
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(await used("trade_quote", { cookie })).toBe(1);
    await useAllBut("trade_quote", own("wallet", "trade_quote"), `w:${key.address}`, 0);
    expectLimitRefusal(expect, await quote(), "trade_quote", 30);
  });

  it("a card build takes one use; a build refused before reading anything is given back", async ({ expect }) => {
    await clearOfTheHour();
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie, state } = await chief.signInAndFirstRun(key);
    const card = state.cards.find((c) => c.status === "open" && c.action.type !== "none")!;
    const b = await chief.post(`/api/cards/${card.id}/build`, {}, cookie);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(await used("card_build", { cookie })).toBe(1);
    expect((await chief.post(`/api/cards/no-such-card/build`, {}, cookie)).status).toBe(404);
    expect(await used("card_build", { cookie })).toBe(1);
    await useAllBut("card_build", own("wallet", "card_build"), `w:${key.address}`, 0);
    expectLimitRefusal(expect, await chief.call(`/api/cards/${card.id}/build`, { method: "POST", body: {}, cookie }), "card_build", 30);
  });
});

describe("a quote's reads land in the day's budget", SLOW, () => {
  // Its own Worker, so nothing else spends while the ledger is compared.
  let solo: Chief;
  const w3 = new World();
  beforeAll(async () => {
    solo = await startChief(w3);
  });
  afterAll(() => solo?.close());

  it("CoinGecko and Helius move by what the quote read (Helius with the RPC estimate on top)", async ({ expect }) => {
    const key = await newKey();
    await standardWallet(w3, key.address);
    const { cookie } = await solo.signInAndFirstRun(key);
    await solo.waitForState(key.address, (s) => !!s.brief); // the first run's brief is written after the run
    const raw = 10_000_000n;
    const { answer, tables } = await jupiterRoute(key.address, JUP_MINT, USDC_MINT, raw, BigInt(Math.floor(10 * JUP_PRICE * 1e6)));
    Object.assign(w3.lookupTables, tables);
    w3.jupiter = (q) => (q.get("inputMint") === JUP_MINT && q.get("taker") === key.address ? answer : { error: "no route" });
    await solo.purgeCache(); // so the quote reads CoinGecko itself instead of the first run's cached answers
    const b = await solo.budget();
    const before = await b.usage();
    const m = w3.mark();
    const q = await solo.call("/api/trade/quote", { method: "POST", body: { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie });
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    const after = await b.usage();
    const cgCalls = w3.since(m, "coingecko").length;
    expect(cgCalls).toBeGreaterThan(0);
    expect(after.coingecko_credits.spent - before.coingecko_credits.spent).toBe(cgCalls);
    expect(after.helius_credits.spent - before.helius_credits.spent).toBeGreaterThanOrEqual(4 + 1);
    expect(after.helius_credits.spent - before.helius_credits.spent).toBeLessThanOrEqual(w3.since(m, "helius").length + 4);
  });
});

describe("the receipt check", SLOW, () => {
  it("is counted per person and spends one Helius credit through the budget", async ({ expect }) => {
    await clearOfTheHour();
    const me = ip();
    const sig = "1".repeat(88);
    const b = await chief.budget();
    const before = (await b.usage()).helius_credits.spent;
    const r = await chief.call<{ error?: string }>(`/api/tx/${sig}/memo`, { headers: hdr(me) });
    expect(r.status).toBe(404); // not a transaction the fake chain knows
    expect(await used("receipt", { ip: me })).toBe(1);
    expect((await b.usage()).helius_credits.spent).toBe(before + 1);
    await useAllBut("receipt", own("visitor", "receipt"), `v4:${me}`, 0);
    const m = world.mark();
    expectLimitRefusal(expect, await chief.call(`/api/tx/${sig}/memo`, { headers: hdr(me) }), "receipt", 30);
    expect(world.since(m)).toEqual([]);
  });
});

describe("example wallets (the demo and the samples) are free to open", SLOW, () => {
  const runNow = (address: string, o: { ip?: string; cookie?: string } = {}) =>
    chief.call<{ started: boolean; saved?: boolean; savedAt?: string | null; reason?: string } & Refusal>("/api/agent/run-now", { method: "POST", body: { wallet: address }, cookie: o.cookie, headers: o.ip ? hdr(o.ip) : undefined });
  const counts = async (o: { ip?: string; cookie?: string }) => ({ looks: await used("looks", o), network: await used("network_looks", o) });

  it("a visitor with no looks left opens one; no looks counter moves; however many open it, visits start one look per check interval (4 hours)", async ({ expect }) => {
    await clearOfTheHour();
    const ex = SAMPLE_WALLETS[0].address;
    await standardWallet(world, ex);
    const me = ip();
    // This network has used all its looks: a pasted wallet is refused.
    await useAllBut("looks", own("visitor", "looks"), `v4:${me}`, 0);
    const pasted = (await newKey()).address;
    expectLimitRefusal(expect, await peek(pasted, { ip: me }), "looks", 3);
    expect(await counts({ ip: me })).toEqual({ looks: 3, network: 0 });
    // The example: opened, its first look started, and nothing counted.
    const others0 = await (await chief.budget()).usageFor("others");
    const first = await peek(ex, { ip: me });
    expect(first.status).toBe(200);
    expect(first.body.started).toBe(true);
    expect(await counts({ ip: me })).toEqual({ looks: 3, network: 0 });
    // What it spent counts against the looks-at-others share of the day's budget.
    const others1 = await (await chief.budget()).usageFor("others");
    expect(others1.coingecko_credits + others1.helius_credits).toBeGreaterThan(others0.coingecko_credits + others0.helius_credits);
    const look = (await chief.state(ex)).lastRun!;
    // Many people (and Check now) at once, from many networks: the saved look, free, with no outside call.
    const many = (await expectFree(expect, () =>
      Promise.all([...Array.from({ length: 12 }, () => peek(ex, { ip: ip() })), ...Array.from({ length: 12 }, () => runNow(ex, { ip: ip() })), peek(ex, { ip: me }), runNow(ex, { ip: me })]),
    )) as Res<{ started: boolean; saved?: boolean; savedAt?: string | null }>[];
    for (const r of many) {
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ started: false, saved: true, savedAt: look.startedAt });
    }
    expect((await chief.state(ex)).lastRun!.id).toBe(look.id);
    expect(await counts({ ip: me })).toEqual({ looks: 3, network: 0 });
    // Half an hour, then a minute short of 4 hours later: still the saved look. At 4 hours: one fresh look, and only one.
    await chief.ageLastRun(ex, 30 * 60);
    expect((await peek(ex, { ip: ip() })).body.started).toBe(false);
    await chief.ageLastRun(ex, PUBLIC_LOOK_GAP_MS / 1000 - 60);
    expect((await runNow(ex, { ip: ip() })).body.started).toBe(false);
    expect((await peek(ex, { ip: ip() })).body.started).toBe(false);
    await chief.ageLastRun(ex, PUBLIC_LOOK_GAP_MS / 1000);
    const again = await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? runNow(ex, { ip: ip() }) : peek(ex, { ip: ip() }))));
    expect(again.filter((r) => r.body.started).length).toBe(1);
    expect((await chief.state(ex)).lastRun!.id).not.toBe(look.id);
    expect(await counts({ ip: me })).toEqual({ looks: 3, network: 0 });
  });

  it("an example that slept a week without visits looks at once on the first visit, and is awake again", async ({ expect }) => {
    await clearOfTheHour();
    const ex = DEMO_WALLET;
    await standardWallet(world, ex);
    expect((await peek(ex, { ip: ip() })).body.started).toBe(true);
    // A week and a day without a visit: its own check puts it to sleep, as any agent's does.
    const weekAgo = new Date(Date.now() - 8 * 86_400_000).toISOString();
    await chief.agentKv(ex, "lastVisit", weekAgo);
    await chief.ageLastRun(ex, 8 * 86_400);
    const asleep = await chief.tick(ex);
    expect(asleep).toMatchObject({ status: "sleeping", nextRunAt: null });
    const before = asleep.lastRun!.id;
    // The first visit: a fresh look at once, and its own checks every 4 hours again.
    const r = await peek(ex, { ip: ip() });
    expect(r.body.started).toBe(true);
    const awake = await chief.state(ex);
    expect(awake.lastRun!.id).not.toBe(before);
    expect(awake.status).not.toBe("sleeping");
    expect(Date.parse(awake.nextRunAt!)).toBeGreaterThan(Date.now() + CHECK_INTERVAL_S * 1000 - 120_000);
    // The next visit right after: the saved look.
    expect((await peek(ex, { ip: ip() })).body).toMatchObject({ started: false, saved: true });
  });

  it("signed in with no looks left: an example still opens and nothing is counted; a pasted wallet counts exactly as before", async ({ expect }) => {
    await clearOfTheHour();
    const ex = SAMPLE_WALLETS[2].address;
    await standardWallet(world, ex);
    const key = await newKey();
    await standardWallet(world, key.address);
    const net = ip();
    const { cookie } = await chief.signIn(key, "siws", net);
    await useAllBut("looks", own("wallet", "looks"), `w:${key.address}`, 0);
    for (const r of [await peek(ex, { cookie, ip: net }), await runNow(ex, { cookie, ip: net })]) expect(r.status).toBe(200);
    expect(await counts({ cookie, ip: net })).toEqual({ looks: 5, network: 0 });
    // A pasted wallet, from a fresh person on a fresh network: one look and one of the network's, as before.
    const other = ip();
    const w = (await newKey()).address;
    await standardWallet(world, w);
    expect((await peek(w, { ip: other })).body.started).toBe(true);
    expect(await counts({ ip: other })).toEqual({ looks: 1, network: 1 });
  });
});

describe("GET /api/limits", SLOW, () => {
  it("lists a visitor's and a wallet's own limits, in the numbers the server enforces, and nothing about new agents", async ({ expect }) => {
    await clearOfTheHour();
    const me = ip();
    const v = (await limitsFor({ ip: me })).body;
    expect(v.who).toBe("visitor");
    expect(Object.keys(v.budget).sort()).toEqual(["lookOthers", "resetsAt", "usedUp"]);
    const extra: Partial<Record<LimitKey, Rule>> = { new_wallets: NEW_WALLETS_PER_NETWORK, network_looks: NETWORK_LOOKS, sign_ins: SIGN_INS_PER_NETWORK, wallet_sign_ins: SIGN_INS_PER_WALLET };
    const ruleOf = (who: Who, k: LimitKey) => extra[k] ?? LIMITS[who][k]!;
    expect(v.limits.map((l) => l.key).sort()).toEqual([...Object.keys(LIMITS.visitor), "network_looks", "new_wallets", "sign_ins"].sort());
    for (const l of v.limits) {
      const rule = ruleOf("visitor", l.key);
      expect(l).toMatchObject({ used: 0, limit: rule.limit, window: rule.window, resetsAt: new Date(windowOf(rule.window).end).toISOString() });
    }
    const key = await newKey();
    const { cookie } = await chief.signIn(key, "siws", me);
    const w = (await limitsFor({ cookie, ip: me })).body;
    expect(w.who).toBe("wallet");
    expect(w.limits.map((l) => l.key).sort()).toEqual([...Object.keys(LIMITS.wallet), "network_looks", "new_wallets", "sign_ins", "wallet_sign_ins"].sort());
    expect(w.limits.find((l) => l.key === "new_wallets")?.used).toBe(1); // the sign-in just now, from this network
    // At the limit /api/limits says so, and the server refuses the next one.
    await useAllBut("why", own("wallet", "why"), `w:${key.address}`, 0);
    expect((await limitsFor({ cookie })).body.limits.find((l) => l.key === "why")).toMatchObject({ used: 30, limit: 30 });
    expectLimitRefusal(expect, await chief.call("/api/why", { method: "POST", body: { wallet: key.address, mint: JUP_MINT }, cookie }), "why", 30);
  });
});

// These change the shared budget and the day's new-agent count, so they run one after another, after everything else.
describe("the shared budget and sign-in", SLOW, () => {
  it("looks at other wallets, signed in or not, stop at their share of the day; own wallets and receipts keep working", async ({ expect }) => {
    await clearOfTheHour();
    // An example wallet opened earlier in this file reads its trading once a day, a few seconds after the visit, and
    // records that against the looks-at-others share: let those readings land before the share is measured below.
    for (const ex of [DEMO_WALLET, ...SAMPLE_WALLETS.map((x) => x.address)]) {
      if (!(await chief.agentKv(ex, "public").catch(() => null))) continue; // never opened here
      await chief.waitForState(ex, (s) => !!s.trading, 30_000);
    }
    const owner = await newKey();
    await standardWallet(world, owner.address);
    const { cookie } = await chief.signInAndFirstRun(owner);
    const w = (await newKey()).address;
    await standardWallet(world, w);
    const b = await chief.budget();
    // A signed-in look at another wallet is recorded against the looks-at-others share; the owner's own run is not.
    const o0 = await b.usageFor("others");
    expect((await peek(w, { cookie })).body.started).toBe(true);
    const o1 = await b.usageFor("others");
    expect(o1.coingecko_credits + o1.helius_credits).toBeGreaterThan(o0.coingecko_credits + o0.helius_credits);
    await chief.ageLastRun(owner.address);
    expect((await chief.call<{ started: boolean }>("/api/agent/run-now", { method: "POST", body: {}, cookie })).body.started).toBe(true);
    const o2 = await b.usageFor("others");
    expect(o2.coingecko_credits + o2.helius_credits).toBe(o1.coingecko_credits + o1.helius_credits);
    // The share of CoinGecko's cap is reached.
    const cap = (await b.usage()).coingecko_credits.cap;
    await b.recordFor("others", "coingecko_credits", cap * OTHERS_SHARE - o2.coingecko_credits);
    expect((await limitsFor({ ip: ip() })).body.budget.lookOthers).toMatchObject({ share: 0.4, open: false });
    const other = (await newKey()).address;
    await standardWallet(world, other);
    const m = world.mark();
    for (const r of [await peek(other, { cookie }), await peek(other, { ip: ip() })]) {
      expect(r.status).toBe(429);
      expect(r.body.error).toMatch(/share of today's budget \(40%\)/);
      expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    }
    expect((await chief.call<Refusal>("/api/why", { method: "POST", body: { wallet: w, mint: JUP_MINT }, cookie })).status).toBe(429);
    // An example wallet still opens (free), with its saved look; no new look starts against the used-up share.
    const ex = SAMPLE_WALLETS[1].address;
    for (const r of [await peek(ex, { ip: ip() }), await peek(ex, { cookie })]) {
      expect(r.status).toBe(200);
      expect(r.body.started).toBe(false);
    }
    expect(world.since(m)).toEqual([]);
    // Refused looks give their uses back.
    expect(await used("looks", { cookie })).toBe(1);
    // The owner's own wallet still gets its regular check and Why?; a receipt link still answers.
    expect((await chief.tick(owner.address)).lastRun).toMatchObject({ trigger: "schedule", stage: "done" });
    const why = await chief.call<{ ok: boolean }>("/api/why", { method: "POST", body: { wallet: owner.address, mint: JUP_MINT }, cookie });
    expect(why.status).toBe(200);
    expect((await chief.call(`/api/tx/${"2".repeat(88)}/memo`, { headers: hdr(ip()) })).status).toBe(404);
  });

  it("when CoinGecko's day is used up, quotes are refused plainly with when it starts again, and nothing is read", async ({ expect }) => {
    await clearOfTheHour();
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

  it("at most 25 new wallets a day from one network; a wallet seen before still signs in", async ({ expect }) => {
    await clearOfTheHour();
    const net = ip();
    await useAllBut("new_wallets", NEW_WALLETS_PER_NETWORK, `v4:${net}`, 1);
    expect((await chief.trySignIn(await newKey(), "siws", net)).status).toBe(200);
    const late = await newKey();
    const refused = await chief.trySignIn(late, "siws", net);
    expectLimitRefusal(expect, refused as Res<Refusal>, "new_wallets", 25);
    expect(refused.setCookie).toBeNull();
    expect(await used("sign_ins", { ip: net })).toBe(1); // the one that signed in; the refused one gave its use back
    expect(await used("new_wallets", { ip: net })).toBe(25);
    // From elsewhere it signs in; then from this network again, as a wallet seen before.
    expect((await chief.trySignIn(late, "siws", ip())).status).toBe(200);
    expect((await chief.trySignIn(late, "siws", net)).status).toBe(200);
  });

  it("past the day's new agents a new wallet still signs in, with no regular checks until 00:00 UTC; the page's state says when", async ({ expect }) => {
    await clearOfTheHour();
    const { start, end } = windowOf("day");
    await chief.useUp("global", counterKey("new_wallets", "everyone", start), NEW_AGENTS_PER_DAY, end, NEW_AGENTS_PER_DAY);
    const key = await newKey();
    await standardWallet(world, key.address);
    const net = ip();
    const r = await chief.trySignIn(key, "siws", net);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ nextRunAt: null, hourlyFrom: new Date(end).toISOString() });
    expect(await used("new_wallets", { ip: net })).toBe(1);
    // Its first look still runs (the owner is on the page), but no regular schedule exists: only the start at 00:00 UTC.
    // (CoinGecko's day was used up by the test before, so that look ends at once; what matters is the schedule.)
    const s = await chief.waitForState(key.address, (x) => x.status === "idle" && !!x.lastRun);
    expect(s).toMatchObject({ nextRunAt: null, hourlyFrom: new Date(end).toISOString() });
    // Run now still looks (counted as usual). (Done before the schedule reads below: a test can't restart an agent it
    // still holds a handle to, and dating the last run back restarts it.)
    await chief.ageLastRun(key.address);
    const cookie = (await chief.signIn(key, "siws", net)).cookie;
    expect((await chief.call<{ started: boolean }>("/api/agent/run-now", { method: "POST", body: {}, cookie })).body.started).toBe(true);
    expect(await used("run_now", { cookie })).toBe(1);
    // Signing in again that day kept it waiting: no regular schedule, only the start at 00:00 UTC.
    type Sched = { callback: string; type: string; time: number };
    const schedules = async () => (await chief.callAgent<Sched[]>(key.address, "listSchedules")).map((x) => ({ callback: x.callback, type: x.type, time: x.time }));
    const before = await schedules();
    expect(before.some((x) => x.type === "interval")).toBe(false);
    const startAt = before.filter((x) => x.callback === "startHourly");
    expect(startAt).toHaveLength(1);
    expect(Math.abs(startAt[0].time * (startAt[0].time < 1e12 ? 1000 : 1) - end)).toBeLessThan(2000);
    expect(await chief.state(key.address)).toMatchObject({ nextRunAt: null, hourlyFrom: new Date(end).toISOString() });
    // At 00:00 UTC (dated back here), with one of that day's new agents free, its scheduled runs start.
    await chief.giveBackUse("global", counterKey("new_wallets", "everyone", start));
    await chief.agentKv(key.address, "hourlyFrom", String(Date.now() - 1000));
    await chief.callAgent(key.address, "startHourly");
    expect((await chief.callAgent<Sched[]>(key.address, "listSchedules")).some((x) => x.type === "interval" && x.callback === "tick")).toBe(true);
    expect(await chief.state(key.address)).toMatchObject({ hourlyFrom: null });
    expect((await chief.state(key.address)).nextRunAt).not.toBeNull();
  });
});

describe("deferred agents and the day's cap", SLOW, () => {
  it("more deferred agents than the day has room for: two start, the third waits for the next day and keeps saying when", async ({ expect }) => {
    await clearOfTheHour();
    const { start, end } = windowOf("day");
    const everyone = counterKey("new_wallets", "everyone", start);
    await chief.useUp("global", everyone, NEW_AGENTS_PER_DAY, end, NEW_AGENTS_PER_DAY);
    const keys = [await newKey(), await newKey(), await newKey()];
    for (const k of keys) {
      await standardWallet(world, k.address);
      const r = await chief.trySignIn(k, "siws", ip());
      expect(r.body).toMatchObject({ nextRunAt: null, hourlyFrom: new Date(end).toISOString() });
    }
    for (const k of keys) await chief.waitForState(k.address, (x) => x.status === "idle" && !!x.lastRun);
    // Their 00:00 UTC comes (dated back here) with room for two of them that day.
    await chief.giveBackUse("global", everyone);
    await chief.giveBackUse("global", everyone);
    type Sched = { id: string; callback: string; type: string; time: number };
    for (const k of keys) {
      await chief.agentKv(k.address, "hourlyFrom", String(Date.now() - 1000));
      // The pending start is the one that "fires" now: take it away, as running it would.
      for (const x of await chief.callAgent<Sched[]>(k.address, "listSchedules")) if (x.callback === "startHourly") await chief.callAgent(k.address, "cancelSchedule", x.id);
      await chief.callAgent(k.address, "startHourly");
    }
    const started: string[] = [];
    const waiting: string[] = [];
    for (const k of keys) {
      const s = await chief.state(k.address);
      const sched = await chief.callAgent<Sched[]>(k.address, "listSchedules");
      if (sched.some((x) => x.type === "interval" && x.callback === "tick")) {
        expect(s.hourlyFrom ?? null).toBeNull();
        started.push(k.address);
      } else {
        // Waits for the next day: no schedule of runs, one start at the next 00:00 UTC, and the page's state says when.
        // (The clock here hasn't really reached 00:00 UTC, so "the next 00:00 UTC" is this day's end.)
        const next = end;
        expect(s).toMatchObject({ nextRunAt: null, hourlyFrom: new Date(next).toISOString() });
        const at = sched.filter((x) => x.callback === "startHourly").map((x) => x.time * (x.time < 1e12 ? 1000 : 1));
        expect(at.some((t) => Math.abs(t - next) < 2000)).toBe(true);
        waiting.push(k.address);
      }
    }
    expect(started).toHaveLength(2);
    expect(waiting).toHaveLength(1);
    expect(await chief.counter("global", everyone)).toBe(NEW_AGENTS_PER_DAY);
  });
});

describe("the watcher's 100 shared slots", SLOW, () => {
  let own2: Chief;
  const w2 = new World();
  beforeAll(async () => {
    own2 = await startChief(w2);
  });
  afterAll(() => own2?.close());

  it("wallets that signed in once and never came back, and the public wallets, can't crowd out a returning owner's alerts", async ({ expect }) => {
    const watcher = await own2.watcher();
    // Ten throwaway wallets, each reporting ten tokens worth watching, last visited a day ago: the list is full.
    const dayAgo = Date.now() - 24 * 3600_000;
    for (let i = 0; i < 10; i++) {
      const tokens = Array.from({ length: 10 }, (_, j) => ({ mint: fakeMint(`idle-${i}-${j}`), symbol: `I${i}${j}` }));
      expect((await watcher.track(`idle-wallet-${i}`, tokens, dayAgo + i)).tokens).toBe(10);
    }
    // The demo wallet is looked at: its tokens rank below every owner, so with the list full it gets none.
    await standardWallet(w2, DEMO_WALLET);
    expect((await own2.post<{ started: boolean }>("/api/peek", { address: DEMO_WALLET })).body.started).toBe(true);
    expect((await watcher.status(DEMO_WALLET)).tokens).toBe(0);
    expect((await watcher.ranking(DEMO_WALLET)).isPublic).toBe(true);
    // A real owner signs in: their first run reports their holdings with their visit, and they are watched.
    const key = await newKey();
    await standardWallet(w2, key.address);
    const { cookie } = await own2.signInAndFirstRun(key);
    const s = await own2.call<{ tokens: number; mode: string }>(`/api/watch/status?wallet=${key.address}`, { cookie });
    expect(s.body.tokens).toBeGreaterThan(0);
    expect(s.body.mode).not.toBe("off");
    // Its rank is its signed-in visit; opening the live connection (the watcher streams for it) doesn't move it.
    const rank = (await watcher.ranking(key.address)).visited;
    expect(rank).toBe(Number(await own2.agentKv(key.address, "ownerVisitAt")));
    const ws = await own2.socket(key.address, cookie);
    await new Promise((r) => setTimeout(r, 1500));
    ws.close();
    expect((await watcher.ranking(key.address)).visited).toBe(rank);
    // The oldest idle wallet gave way; the newest idle ones are still watched.
    expect((await watcher.status("idle-wallet-0")).tokens).toBeLessThan(10);
    expect((await watcher.status("idle-wallet-9")).tokens).toBe(10);
  });

  it("the public wallets hold at most 10 slots in all, even with room to spare", async ({ expect }) => {
    const fresh = await startChief(new World());
    try {
      const watcher = await fresh.watcher();
      const tokens = Array.from({ length: 15 }, (_, j) => ({ mint: fakeMint(`pub-${j}`) }));
      expect((await watcher.track("public-wallet", tokens, 0, true)).tokens).toBe(10);
      expect((await watcher.track("owner-wallet", tokens.slice(0, 3), Date.now(), false)).tokens).toBe(3);
    } finally {
      await fresh.close();
    }
  });
});

/** A made-up token address for the watcher tests (it only needs to be distinct). */
function fakeMint(label: string): string {
  return label.padEnd(32, "x");
}
