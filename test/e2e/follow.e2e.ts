// The Danger Zone end to end: the built Worker with its FollowDesk Durable Objects in workerd, the stand-in for the
// on-chain part (FOLLOW_FAKE_CHAIN=1, test-only), and the fake outside world (Solana, Jupiter, CoinGecko, Bumpwise's
// site.json). Owners sign in, accept, set up with signed transactions the server checks, and the desk copies
// Breakout's pushed and published trades with a throwaway Chief key. Plus every refusal: wallets off the allowlist,
// forged or replayed pushes, rule failures; and a restart with a signature whose end isn't known.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PUSH_MAX_BYTES, type FollowEvent, type FollowState } from "../../src/core/follow/contract";
import { BAD_PUSHES_PER_MIN, IP_PUSHES_PER_MIN, PUSH_RATE_PER_MIN } from "../../src/core/follow/push";
import { FLAG_HALTED } from "../../src/core/follow/desk";
import { fakeAddress, fakeEffect } from "../../src/core/follow/fakeChain";
import { USDC_MINT } from "../../src/core/jupiter";
import { addr } from "../support/wallet";
import { BREAKOUT_MINT, BREAKOUT_PRICE, installFollowWorld, mintData, newChiefKey, newPushKey, pushBody, pushEvent, siteBody, siteCard, type FollowWorld, type PushKey } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { withExtraInstruction } from "./support/tx";
import { jupiterRoute, World } from "./support/world";

let chief: Chief;
let fw: FollowWorld;
let pushKey: PushKey;
let chiefAddress: string;
const world = new World();
const owners: TestKey[] = [];
let outsider: TestKey;
const BREAKOUT_POOL = addr("pool:BRK");
const DIRTY_MINT = addr("mint:DIRTY");
/** Jupiter's price per token for a route, when a test wants it away from CoinGecko's. */
const jupPrice: Record<string, number> = {};

beforeAll(async () => {
  for (let i = 0; i < 8; i++) owners.push(await newKey());
  outsider = await newKey();
  pushKey = await newPushKey();
  const ck = await newChiefKey();
  chiefAddress = ck.address;
  fw = installFollowWorld(world, ck.address);
  fw.mint[BREAKOUT_MINT] = mintData();
  fw.mint[DIRTY_MINT] = mintData({ freezeAuthority: true });
  world.addMarket({ mint: BREAKOUT_MINT, symbol: "BRK", priceUsd: BREAKOUT_PRICE, reserveUsd: 2_000_000, topPool: BREAKOUT_POOL }, { mint: DIRTY_MINT, symbol: "DRT", priceUsd: BREAKOUT_PRICE, reserveUsd: 2_000_000, topPool: BREAKOUT_POOL });
  world.addPool({ pool: BREAKOUT_POOL, reserveUsd: 2_000_000 });
  world.addInfo({ mint: BREAKOUT_MINT, holders: 50_000, top10Pct: 20 }, { mint: DIRTY_MINT, holders: 50_000, top10Pct: 20 });
  // Jupiter: the recorded route moved onto the vault, priced at the market (or a test's own price).
  world.overrides.push(({ service, url }) => {
    if (service !== "jupiter") return undefined;
    return (async () => {
      const q = url.searchParams;
      const input = q.get("inputMint")!;
      const output = q.get("outputMint")!;
      const mint = input === USDC_MINT ? output : input;
      const price = jupPrice[mint] ?? world.markets.get(mint)?.priceUsd;
      if (!price) return new Response(JSON.stringify({ error: "no route" }), { status: 400 });
      const amount = BigInt(q.get("amount")!);
      const out = input === USDC_MINT ? BigInt(Math.floor(Number(amount) / price)) : BigInt(Math.floor(Number(amount) * price));
      const { answer } = await jupiterRoute(q.get("taker")!, input, output, amount, out);
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    })();
  });
  chief = await startChief(world, {
    secrets: {
      FOLLOW_WALLETS: owners.map((o) => o.address).join(","),
      FOLLOW_PUSH_KEY_ID: pushKey.keyId,
      FOLLOW_PUSH_PUBKEY: pushKey.pubkey,
      FOLLOW_CHIEF_KEY: ck.secret,
      FOLLOW_FAKE_CHAIN: "1",
    },
  });
});
afterAll(() => chief?.close());

// ------------------------------------------------------------------------------------------------ helpers

const cookies = new Map<string, string>();
async function cookieOf(key: TestKey) {
  if (!cookies.has(key.address)) cookies.set(key.address, (await chief.signIn(key)).cookie);
  return cookies.get(key.address)!;
}
const stateOf = async (key: TestKey) => (await chief.call<FollowState>("/api/follow/state", { cookie: await cookieOf(key) })).body;

async function waitFor(key: TestKey, pred: (s: FollowState) => boolean, timeoutMs = 45_000): Promise<FollowState> {
  const until = Date.now() + timeoutMs;
  let last: FollowState | null = null;
  while (Date.now() < until) {
    last = await stateOf(key);
    if (pred(last)) return last;
    await sleep(250);
  }
  throw new Error(`the desk never got there; last journal: ${JSON.stringify(last?.journal.slice(0, 6).map((e) => [e.ticketId, e.state, e.why]))}`);
}
const row = (s: FollowState, ticket: string) => s.journal.find((e) => e.ticketId.startsWith(ticket));

type Progress = { setupId: string; steps: number; done: number[]; next: { index: number; transaction: string } | null; error?: string; failedStep?: number; ok?: boolean; signature?: string };

/** The page's way through the routes: each step simulated as Phantom does (fw), signed by the owner, sent and confirmed. */
async function stepThrough(key: TestKey, cookie: string, start: Progress, stopAfter = Infinity) {
  let p = start;
  const answers: { status: number; body: Progress }[] = [];
  for (let n = 0; p.next && n < stopAfter; n++) {
    expect(fw.simulateNow(p.next.transaction), `step ${p.next.index} would fail in the wallet`).toBeNull();
    const r = await chief.post<Progress>("/api/follow/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, key) }, cookie);
    answers.push(r);
    if (r.status !== 200) break;
    p = r.body;
  }
  return { last: p, answers };
}

/** Signs in, accepts, sets up a $100 account (the four steps signed one at a time), and waits for the first pass. */
async function setUp(key: TestKey) {
  const cookie = await cookieOf(key);
  expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
  const s = await chief.post<Progress>("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie);
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const { last } = await stepThrough(key, cookie, s.body);
  expect(last.done, JSON.stringify(last)).toEqual([1, 2, 3, 4]);
  const st = await waitFor(key, (x) => x.status === "watching" && x.feed.lastCheckedAt !== null);
  return { cookie, vault: st.account!.vault };
}

async function sendPush(events: FollowEvent[], o: { key?: PushKey; sentAt?: string; body?: string; signature?: string | null } = {}) {
  const body = o.body ?? pushBody(events, pushKey.keyId, o.sentAt);
  const signature = o.signature === undefined ? await (o.key ?? pushKey).sign(body) : o.signature;
  return chief.call<{ accepted: number; ignored: number; error?: string }>("/api/follow/events", { method: "POST", body, headers: signature === null ? {} : { "x-chief-signature": signature } });
}

/** TEST-ONLY: one pass of an owner's desk now (what its minute alarm runs), through the Durable Object binding. */
async function pass(key: TestKey) {
  // Each pass stands for a new minute: the shared price watcher reads afresh (a reading counts once, desk.ts).
  await (await chief.priceWatch()).age(60_000);
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  await (ns.get(ns.idFromName(`follow-${key.address}`)) as unknown as { tick(): Promise<unknown> }).tick();
}

const swapsSent = (vault: string) => world.sent.map((s) => ({ ...s, effect: fakeEffect(s.wire) })).filter((s) => s.effect?.kind === "swap" && s.effect.vault === vault);

// ------------------------------------------------------------------------------------------------ the tests

describe("the Danger Zone routes", () => {
  it("gives a wallet off the allowlist nothing from any route, and asks everyone else to sign in", async () => {
    const cookie = await cookieOf(outsider);
    const state = await chief.call("/api/follow/state", { cookie });
    expect(state.status).toBe(200);
    expect(state.body).toEqual({ allowed: false });
    for (const path of ["/api/follow/accept", "/api/follow/settings", "/api/follow/setup", "/api/follow/setup/step", "/api/follow/owner", "/api/follow/owner/submit"]) {
      const r = await chief.post(path, { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE, settings: {}, depositUsd: 10, kind: "stop" }, cookie);
      expect(r.status, path).toBe(403);
      expect(JSON.stringify(r.body)).not.toMatch(/vault|account|journal/);
      expect((await chief.post(path, {}, null)).status, path).toBe(401);
    }
    expect((await chief.call("/api/follow/state")).status).toBe(401);
  });

  it("the owner accepts the exact words, settings are clamped, and setup sends only what was built", async () => {
    const key = owners[0];
    const cookie = await cookieOf(key);
    expect(await stateOf(key)).toMatchObject({ allowed: true, status: "not_set_up", accepted: null, account: null });
    expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: "I understand" }, cookie)).status).toBe(400);
    expect((await chief.post("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie)).status).toBe(409);
    expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
    const st = await chief.post<{ settings: { perTradeUsd: number; minUsd: number } }>("/api/follow/settings", { settings: { perTradeUsd: 1e9, minUsd: -5, sharePct: null, maxOpenUsd: 15, perDayUsd: 15, paused: false } }, cookie);
    expect(st.body.settings).toMatchObject({ perTradeUsd: 250, minUsd: 1 });
    await chief.post("/api/follow/settings", { settings: { perTradeUsd: 5, sharePct: null, minUsd: 1, maxOpenUsd: 15, perDayUsd: 15, paused: false } }, cookie);
    const s = await chief.post<Progress>("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ steps: 4, done: [], next: { index: 1 } });
    const sent = world.sent.length;
    // A wallet that adds a SOL transfer to step 1: refused, nothing sent.
    const tampered = await withExtraInstruction(s.body.next!.transaction, key, addr("attacker"));
    const bad = await chief.post<{ error: string; notSent: boolean }>("/api/follow/setup/step", { setupId: s.body.setupId, index: 1, signedTransaction: tampered }, cookie);
    expect(bad.status).toBe(403);
    expect(bad.body).toMatchObject({ notSent: true });
    expect(bad.body.error).toMatch(/your wallet changed the transaction/);
    expect(world.sent.length).toBe(sent);
    // Partway: the state shows the setup under way, and step 2 is built only after step 1 is on chain.
    const one = await stepThrough(key, cookie, s.body, 1);
    expect(one.last).toMatchObject({ ok: true, done: [1], next: { index: 2 } });
    expect((await stateOf(key)).setup).toMatchObject({ done: [1], steps: 4 });
    // The same step sent again: refused.
    expect((await chief.post("/api/follow/setup/step", { setupId: s.body.setupId, index: 1, signedTransaction: await signWire(s.body.next!.transaction, key) }, cookie)).status).toBe(409);
    const rest = await stepThrough(key, cookie, one.last);
    expect(rest.last).toMatchObject({ ok: true, done: [1, 2, 3, 4], next: null });
    const after = await waitFor(key, (x) => x.status === "watching");
    expect(after.setup).toBeNull();
    expect(after.account).toMatchObject({ owner: key.address, chiefKey: chiefAddress, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
    expect(after.account!.createdSignatures).toHaveLength(4);
  });
});

describe("the stop flag's account closed", () => {
  // Before the desk tests: the budget test there uses up the day's CoinGecko credits.
  it("halts sales, said plainly; the owner puts it back through the real route and the waiting sale goes", async () => {
    const key = owners[7];
    const { cookie, vault } = await setUp(key);
    await sendPush([pushEvent("opened", 1700)]);
    await waitFor(key, (x) => row(x, "tk:1700:opened")?.state === "landed");
    // A wallet's "close empty accounts" tool closes the empty stop flag (the fake chain's marker for it).
    const flag = (await chief.call<FollowState>("/api/follow/state", { cookie })).body.account!.stopFlag;
    const closed = await fakeAddress(`${flag}:closed`);
    world.setWallet(closed, [{ label: `${closed}:closed`, mint: USDC_MINT, amount: 1n, decimals: 6, owner: closed }]);
    // Breakout's exit comes: the desk reads the account for it, finds the flag closed, and holds the sale.
    await sendPush([pushEvent("closed", 1700)]);
    await pass(key);
    let s = await waitFor(key, (x) => x.problem === FLAG_HALTED);
    expect(s.status).toBe("problem");
    expect(swapsSent(vault).map((x) => x.effect!.side)).toEqual(["buy"]); // the sale waits
    const built = await chief.post<{ actionId: string; transaction: string }>("/api/follow/owner", { kind: "flag" }, cookie);
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    expect((await chief.post("/api/follow/owner/submit", { actionId: built.body.actionId, signedTransaction: await signWire(built.body.transaction, key) }, cookie)).status).toBe(200);
    await pass(key);
    s = await waitFor(key, (x) => row(x, "tk:1700:closed")?.state === "landed");
    expect(s.status).toBe("watching");
    expect(swapsSent(vault).map((x) => x.effect!.side)).toEqual(["buy", "sell"]);
  });
});

describe("the desk", () => {
  it("copies Breakout's pushed buy, part sale and exit with the Chief key", async () => {
    const key = owners[1];
    const { vault } = await setUp(key);
    const r = await sendPush([pushEvent("opened", 500)]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ accepted: 1, ignored: 0 });
    let s = await waitFor(key, (x) => row(x, "tk:500:opened")?.state === "landed");
    expect(s.positions[0]).toMatchObject({ tradeSeq: 500, heldRaw: "10000000", costUsd: 5, status: "open" });
    // Every Jupiter request: the vault's shared-accounts route, at most 14 accounts, never Manifest.
    const asked = world.requests.filter((q) => q.service === "jupiter" && new URL(q.url).searchParams.get("taker") === vault).map((q) => new URL(q.url).searchParams);
    expect(asked.length).toBeGreaterThanOrEqual(2);
    for (const q of asked) {
      expect(q.get("maxAccounts")).toBe("14");
      expect(q.get("useSharedAccounts")).toBe("true");
      expect(q.get("excludeDexes")!.split(",")).toContain("Manifest");
    }
    const buy = swapsSent(vault);
    expect(buy).toHaveLength(1);
    expect(buy[0].effect).toMatchObject({ side: "buy", in: USDC_MINT, out: BREAKOUT_MINT, in_amount: "5000000" });
    expect(row(s, "tk:500:opened")!.signature).toBe(buy[0].signature);
    await sendPush([pushEvent("exit_partial", 500, { sharePct: 50 })]);
    s = await waitFor(key, (x) => row(x, "tk:500:exit_partial")?.state === "landed");
    expect(s.positions[0]).toMatchObject({ heldRaw: "5000000", status: "open" });
    await sendPush([pushEvent("closed", 500)]);
    s = await waitFor(key, (x) => row(x, "tk:500:closed")?.state === "landed");
    expect(s.positions[0]).toMatchObject({ heldRaw: "0", status: "closed", realizedUsd: 5 });
    expect(swapsSent(vault).map((x) => x.effect!.side)).toEqual(["buy", "sell", "sell"]);
  });

  it("refuses forged, replayed, stale, oversized and non-Breakout pushes, and a refusal changes nothing", async () => {
    const forger = await newPushKey(pushKey.keyId);
    const high = pushEvent("opened", 501, { ledgerSeq: 900_000, id: "push:900000" });
    expect((await sendPush([high], { key: forger })).status).toBe(401);
    expect((await sendPush([pushEvent("opened", 501)], { signature: null })).status).toBe(401);
    expect((await sendPush([pushEvent("opened", 501)], { sentAt: new Date(Date.now() - 5 * 60_000).toISOString() })).body.error).toBe("the push is not fresh");
    expect((await sendPush([pushEvent("opened", 501, { trader: "trend" as never })])).status).toBe(400);
    const big = pushBody([pushEvent("opened", 501)], pushKey.keyId) + " ".repeat(PUSH_MAX_BYTES);
    expect((await sendPush([], { body: big })).status).toBe(413);
    // The forged push named ledger 900000: refused, so a lower honest number still goes through.
    const ok = pushEvent("plan_changed", 501);
    const body = pushBody([ok], pushKey.keyId);
    const sig = await pushKey.sign(body);
    expect((await sendPush([], { body, signature: sig })).status).toBe(200);
    // The same push again is a replay.
    const replay = await sendPush([], { body, signature: sig });
    expect(replay.status).toBe(409);
    expect(replay.body.error).toMatch(/replay/);
  });

  it("from the site: a new Breakout trade is bought, and a close with no exit seen first sells it all", async () => {
    const key = owners[2];
    const { vault } = await setUp(key);
    const openedAt = new Date().toISOString();
    fw.site = siteBody([siteCard(600, { openedAt })]);
    await pass(key);
    let s = await waitFor(key, (x) => row(x, "tk:600:opened")?.state === "landed");
    fw.site = siteBody([siteCard(600, { openedAt, open: false, closedAt: new Date().toISOString(), exitReason: "take_profit", exit: 0.6, pnlUsd: 20, pnlPct: 20 })]);
    await pass(key);
    s = await waitFor(key, (x) => row(x, "tk:600:closed")?.state === "landed");
    expect(row(s, "tk:600:closed")).toMatchObject({ action: "SELL_ALL", side: "sell" });
    expect(s.results.find((x) => x.tradeSeq === 600)).toMatchObject({ breakout: { inUsd: 100, pnlUsd: 20, pnlPct: 20 }, mine: { costUsd: 5, missed: false } });
    // The push of the same open, late, never buys again.
    await sendPush([pushEvent("opened", 600)]);
    await pass(key);
    expect(swapsSent(vault).map((x) => x.effect!.side)).toEqual(["buy", "sell"]);
    fw.site = siteBody([]);
  });

  it("backstops: sells 60 minutes past Breakout's time limit, and after three checks under the stop", async () => {
    const key = owners[3];
    await setUp(key);
    const late = new Date(Date.now() - 61 * 60_000).toISOString();
    await sendPush([pushEvent("opened", 700, { plan: { stopUsd: 0.45, targetUsd: 0.6, exitBy: late, trailBps: null } })]);
    let s = await waitFor(key, (x) => row(x, "bs:700:time")?.state === "landed");
    expect(row(s, "bs:700:time")).toMatchObject({ action: "SELL_ALL", side: "sell" });
    await sendPush([pushEvent("opened", 701)]);
    s = await waitFor(key, (x) => row(x, "tk:701:opened")?.state === "landed");
    world.markets.get(BREAKOUT_MINT)!.priceUsd = 0.44;
    try {
      await chief.purgeCache();
      await pass(key);
      await pass(key);
      s = await stateOf(key);
      expect(row(s, "bs:701:stop")).toBeUndefined();
      await pass(key);
      s = await waitFor(key, (x) => row(x, "bs:701:stop")?.state === "landed");
      expect(s.positions.find((p) => p.tradeSeq === 701)!.status).toBe("closed");
    } finally {
      world.markets.get(BREAKOUT_MINT)!.priceUsd = BREAKOUT_PRICE;
    }
  });

  it("misses a late buy; skips while paused; refuses a token failing the token rules and one whose sell probe fails", async () => {
    const key = owners[4];
    const { cookie, vault } = await setUp(key);
    await sendPush([pushEvent("opened", 800, { at: new Date(Date.now() - 6 * 60_000).toISOString() })]);
    let s = await waitFor(key, (x) => row(x, "tk:800")?.state === "missed");
    expect(row(s, "tk:800")!.why).toMatch(/over 5 minutes old/);
    await sendPush([pushEvent("opened", 801, { mint: DIRTY_MINT, symbol: "DRT" })]);
    s = await waitFor(key, (x) => row(x, "tk:801") !== undefined);
    expect(row(s, "tk:801")).toMatchObject({ state: "refused", why: "token rules: not clean: someone can still freeze it" });
    fw.probeFails = true;
    try {
      await sendPush([pushEvent("opened", 802)]);
      s = await waitFor(key, (x) => row(x, "tk:802") !== undefined);
      expect(row(s, "tk:802")!.state).toBe("refused");
      expect(row(s, "tk:802")!.why).toMatch(/^sell probe failed: selling it back through the sell permission would fail/);
    } finally {
      fw.probeFails = false;
    }
    await chief.post("/api/follow/settings", { settings: { ...s.settings, paused: true } }, cookie);
    await sendPush([pushEvent("opened", 803)]);
    s = await waitFor(key, (x) => row(x, "tk:803") !== undefined);
    expect(s.status).toBe("paused");
    expect(row(s, "tk:803")).toMatchObject({ state: "skipped" });
    expect(swapsSent(vault)).toHaveLength(0);
    expect(s.results).toEqual([]);
  });

  it("after a restart, a claim whose end wasn't known is looked up on Solana: recorded if it landed, never sent again", async () => {
    const key = owners[5];
    const { vault } = await setUp(key);
    await sendPush([pushEvent("opened", 900)]);
    const s = await waitFor(key, (x) => row(x, "tk:900:opened")?.state === "landed");
    const sig = row(s, "tk:900:opened")!.signature!;
    const name = `follow-${key.address}`;
    // TEST-ONLY: rewind the desk to just after sending: the claim "sent", no position yet. Plus a claim that never
    // reached Solana at all.
    await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
    const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name });
    const journal = JSON.parse((await st.exec<{ v: string }>("SELECT v FROM kv WHERE k = 'journal'"))[0].v) as Record<string, unknown>[];
    const desk = JSON.parse((await st.exec<{ v: string }>("SELECT v FROM kv WHERE k = 'desk'"))[0].v) as { positions: unknown[] };
    const claim = journal.find((e) => e.signature === sig)!;
    const ghost = { ...claim, ticketId: "tk:901:opened:1", tradeSeq: 901, signature: "5".repeat(87), state: "claimed", applied: false };
    const rewound = [ghost, { ...claim, state: "sent", applied: false }, ...journal.filter((e) => e !== claim)];
    desk.positions = [];
    await st.exec("UPDATE kv SET v = ? WHERE k = 'journal'", JSON.stringify(rewound));
    await st.exec("UPDATE kv SET v = ? WHERE k = 'desk'", JSON.stringify(desk));
    await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
    const sent = world.sent.length;
    fw.blockhashValid = false;
    try {
      await pass(key);
      const after = await waitFor(key, (x) => x.positions.length === 1 && row(x, "tk:901")?.state === "failed");
      expect(world.sent.length).toBe(sent);
      expect(row(after, "tk:900:opened")).toMatchObject({ state: "landed", signature: sig });
      expect(after.positions[0]).toMatchObject({ tradeSeq: 900, heldRaw: "10000000", costUsd: 5 });
      expect(row(after, "tk:901")!.why).toBe("it never landed (its blockhash expired); nothing was resent");
      expect(swapsSent(vault)).toHaveLength(1);
    } finally {
      fw.blockhashValid = true;
    }
  });

  it("the money controls stay open when the warning must be accepted again; setup and new buys wait", async () => {
    const key = owners[6];
    const { cookie } = await setUp(key);
    await sendPush([pushEvent("opened", 1050)]);
    await waitFor(key, (x) => row(x, "tk:1050:opened")?.state === "landed");
    const name = `follow-${key.address}`;
    /** TEST-ONLY: what a new wording version looks like to this owner: an old acceptance, or none. */
    async function setAccepted(accepted: unknown) {
      await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
      const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "FollowDesk", { name });
      const desk = JSON.parse((await st.exec<{ v: string }>("SELECT v FROM kv WHERE k = 'desk'"))[0].v);
      desk.accepted = accepted;
      await st.exec("UPDATE kv SET v = ? WHERE k = 'desk'", JSON.stringify(desk));
      await chief.mf.unsafeEvictDurableObject("chief", "FollowDesk", { name }).catch(() => {});
    }
    await setAccepted({ at: new Date().toISOString(), version: ACCEPT_VERSION - 1 });
    expect((await stateOf(key)).accepted).toMatchObject({ version: ACCEPT_VERSION - 1 });
    // Waits: setup and new buys.
    const setup = await chief.post<{ error: string }>("/api/follow/setup", { depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 }, cookie);
    expect(setup.status).toBe(409);
    expect(setup.body.error).toMatch(/accept/);
    await sendPush([pushEvent("opened", 1051)]);
    let s = await waitFor(key, (x) => row(x, "tk:1051") !== undefined);
    expect(row(s, "tk:1051")).toMatchObject({ state: "skipped" });
    expect(row(s, "tk:1051")!.why).toMatch(/new wording to accept/);
    // Open: sells, pausing, withdrawing, the stop flag; with no acceptance at all too.
    await sendPush([pushEvent("closed", 1050)]);
    s = await waitFor(key, (x) => row(x, "tk:1050:closed")?.state === "landed");
    const paused = await chief.post<{ settings: { paused: boolean; perTradeUsd: number } }>("/api/follow/settings", { settings: { ...s.settings, paused: true } }, cookie);
    expect(paused.status).toBe(200);
    expect(paused.body.settings).toMatchObject({ paused: true, perTradeUsd: 5 });
    expect((await chief.post("/api/follow/owner", { kind: "withdraw", mint: USDC_MINT, amountRaw: 1_000_000 }, cookie)).status).toBe(400); // a decimal string only
    const w = await chief.post<{ actionId: string; transaction: string }>("/api/follow/owner", { kind: "withdraw", mint: USDC_MINT, amountRaw: "1000000" }, cookie);
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    const ws = await chief.post<{ ok: boolean; signature: string }>("/api/follow/owner/submit", { actionId: w.body.actionId, signedTransaction: await signWire(w.body.transaction, key) }, cookie);
    expect(ws.status, JSON.stringify(ws.body)).toBe(200);
    expect(ws.body.ok).toBe(true);
    await setAccepted(null);
    const stop = await chief.post<{ actionId: string; transaction: string }>("/api/follow/owner", { kind: "stop" }, cookie);
    expect(stop.status).toBe(200);
    const ss = await chief.post("/api/follow/owner/submit", { actionId: stop.body.actionId, signedTransaction: await signWire(stop.body.transaction, key) }, cookie);
    expect(ss.status, JSON.stringify(ss.body)).toBe(200);
    s = await stateOf(key);
    expect(s.accepted).toBeNull();
    expect(s.status).toBe("stopped");
    expect(s.vaultBalances[0]).toMatchObject({ mint: USDC_MINT, symbol: "USDC", decimals: 6 });
    // A new Breakout buy while the flag is up: a visible row at once, nothing sent.
    const before = world.sent.length;
    await sendPush([pushEvent("opened", 1052)]);
    s = await waitFor(key, (x) => row(x, "tk:1052") !== undefined);
    expect(row(s, "tk:1052")).toMatchObject({ state: "skipped", side: "buy", why: "the stop flag is raised: no buys" });
    expect(world.sent.length).toBe(before);
    const resume = await chief.post<{ actionId: string; transaction: string }>("/api/follow/owner", { kind: "resume" }, cookie);
    expect((await chief.post("/api/follow/owner/submit", { actionId: resume.body.actionId, signedTransaction: await signWire(resume.body.transaction, key) }, cookie)).status).toBe(200);
    expect((await stateOf(key)).status).toBe("paused");
  });

  it("budget caps: once the day's CoinGecko credits are used, the desk makes no CoinGecko call and buys nothing", async () => {
    const key = owners[1]; // set up earlier, nothing open
    const budget = await chief.budget();
    const u = await budget.usage();
    await budget.record("coingecko_credits", u.coingecko_credits.cap);
    const from = world.mark();
    await sendPush([pushEvent("opened", 1000)]);
    const s = await waitFor(key, (x) => row(x, "tk:1000") !== undefined);
    expect(row(s, "tk:1000")).toMatchObject({ state: "skipped", why: "the day's CoinGecko budget is used up, so the token can't be checked" });
    expect(world.since(from, "coingecko")).toEqual([]);
  });
});

describe("pushes and their limits", () => {
  // Last in this file: it sends a minute's worth of forged pushes.
  it("only verified pushes count toward the push rate: a flood of forged ones is answered 429 and never blocks Bumpwise", async () => {
    const forger = await newPushKey(pushKey.keyId);
    const statuses: number[] = [];
    for (let i = 0; i < PUSH_RATE_PER_MIN + 5; i++) statuses.push((await sendPush([pushEvent("plan_changed", 700)], { key: forger })).status);
    expect(statuses.slice(0, BAD_PUSHES_PER_MIN)).toEqual(Array(BAD_PUSHES_PER_MIN).fill(401));
    expect(statuses.slice(BAD_PUSHES_PER_MIN).every((x) => x === 429)).toBe(true);
    expect((await sendPush([pushEvent("plan_changed", 700)])).status).toBe(200);
  });

  it("one address sending too many is cut before any signature is checked; another address is not", async () => {
    const statuses: number[] = [];
    let last: { error?: string } = {};
    for (let i = 0; i <= IP_PUSHES_PER_MIN; i++) {
      const r = await chief.call<{ error?: string }>("/api/follow/events", { method: "POST", body: "{}", headers: { "x-chief-signature": "AAAA", "cf-connecting-ip": "203.0.113.9" } });
      statuses.push(r.status);
      last = r.body;
    }
    expect(statuses.at(-1)).toBe(429);
    expect(last.error).toBe("too many pushes from this address");
    const body = pushBody([pushEvent("plan_changed", 701)], pushKey.keyId);
    const ok = await chief.call("/api/follow/events", { method: "POST", body, headers: { "x-chief-signature": await pushKey.sign(body), "cf-connecting-ip": "198.51.100.7" } });
    expect(ok.status).toBe(200);
  });
});

