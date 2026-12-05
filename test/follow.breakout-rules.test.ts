// A Breakout copy's buy rules, aligned with what Breakout itself clears: no market tiers (Breakout's pick is trusted,
// missing market facts never refuse), mint and freeze authority off with one pinned issuer (ORE, exactly its key, no
// freeze), the six Token-2022 features the engine refuses, a 1% round trip, a 1% buy slippage (sales untouched), and the
// price vs Breakout's fill at 1.5%. Plans keep their own token rules, unchanged.
import { describe, expect, it } from "vitest";
import { getBase58Encoder } from "@solana/kit";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowRule } from "../src/core/follow/contract";
import { Desk, type DeskStore } from "../src/core/follow/desk";
import { planKeyRing } from "../src/core/follow/planKey";
import { BRIDGED_ISSUERS, judgeBreakout, judgeToken, mintFacts, PROGRAM_MINTERS, sellStartBps, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, type MarketFacts } from "../src/core/follow/rules";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, GOOD_MARKET, mintData, pushEvent, setUpOneByOne, testWrapSecret } from "./e2e/support/follow";
import { newKey, signWire } from "./e2e/support/keys";

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}

const ORE = "oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp";
const ORE_KEY = "BiN8KJqtGanTmHzgTyJA3ALwLaqygt5KzRydH7gX5rf4";
const OTHER_KEY = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const UNPINNED = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

/** A mint account's bytes: a mint authority at this address (or none), a freeze authority (or none). */
function mintWith(o: { mintKey?: string | null; freezeKey?: string | null } = {}): Uint8Array {
  const d = mintData();
  const v = new DataView(d.buffer);
  if (o.mintKey) {
    v.setUint32(0, 1, true);
    d.set(getBase58Encoder().encode(o.mintKey), 4);
  }
  if (o.freezeKey) {
    v.setUint32(46, 1, true);
    d.set(getBase58Encoder().encode(o.freezeKey), 50);
  }
  return d;
}
/** A Token-2022 mint with these extensions (type and body), as Solana stores it. */
function mint2022(exts: { type: number; body: Uint8Array }[]): Uint8Array {
  const base = mintData();
  const len = 166 + exts.reduce((n, e) => n + 4 + e.body.length, 0);
  const d = new Uint8Array(len);
  d.set(base, 0);
  d[165] = 1; // account type: mint
  const v = new DataView(d.buffer);
  let at = 166;
  for (const e of exts) {
    v.setUint16(at, e.type, true);
    v.setUint16(at + 2, e.body.length, true);
    d.set(e.body, at + 4);
    at += 4 + e.body.length;
  }
  return d;
}
const transferFee = (bps: number) => {
  const b = new Uint8Array(108);
  const v = new DataView(b.buffer);
  v.setUint16(88, bps, true); // older
  v.setUint16(106, bps, true); // newer
  return { type: 1, body: b };
};
const breakout = (data: Uint8Array, program = TOKEN_2022_PROGRAM, mint = BREAKOUT_MINT, market: MarketFacts | null = GOOD_MARKET) => judgeBreakout(mint, mintFacts(program, data), market);

describe("a Breakout copy's mint rules", () => {
  it("ORE with exactly its pinned key and no freeze passes; any other key, or a freeze authority, refuses; an unpinned mint with an authority refuses", () => {
    expect(PROGRAM_MINTERS[ORE]).toEqual({ token: "ORE", issuer: "ore-minter", key: ORE_KEY });
    expect(breakout(mintWith({ mintKey: ORE_KEY }), TOKEN_PROGRAM, ORE)).toMatchObject({ ok: true, refusals: [] });
    expect(breakout(mintWith({ mintKey: OTHER_KEY }), TOKEN_PROGRAM, ORE)).toMatchObject({ ok: false, refusals: ["someone can still mint more of it"] });
    expect(breakout(mintWith({ mintKey: ORE_KEY, freezeKey: ORE_KEY }), TOKEN_PROGRAM, ORE)).toMatchObject({ ok: false, refusals: ["someone can still freeze it"] });
    expect(breakout(mintWith({ mintKey: ORE_KEY }), TOKEN_PROGRAM, UNPINNED)).toMatchObject({ ok: false, refusals: ["someone can still mint more of it"] });
    expect(breakout(mintWith({ freezeKey: OTHER_KEY }), TOKEN_PROGRAM, UNPINNED)).toMatchObject({ ok: false, refusals: ["someone can still freeze it"] });
    expect(breakout(mintWith(), TOKEN_PROGRAM, UNPINNED).ok).toBe(true);
  });

  it("a wrapped major passes with its issuer's mint and freeze keys, and refuses when either key isn't the issuer's", () => {
    const cbBTC = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";
    const [cb1, cb2] = BRIDGED_ISSUERS[cbBTC].keys;
    expect(BRIDGED_ISSUERS[cbBTC]).toMatchObject({ token: "cbBTC", issuer: "coinbase" });
    expect(breakout(mintWith({ mintKey: cb1, freezeKey: cb2 }), TOKEN_PROGRAM, cbBTC)).toMatchObject({ ok: true, refusals: [] });
    expect(breakout(mintWith({ mintKey: cb2 }), TOKEN_PROGRAM, cbBTC).ok).toBe(true); // a freeze authority off is fine too
    expect(breakout(mintWith({ mintKey: OTHER_KEY, freezeKey: cb2 }), TOKEN_PROGRAM, cbBTC)).toMatchObject({ ok: false, refusals: ["someone can still mint more of it"] });
    expect(breakout(mintWith({ mintKey: cb1, freezeKey: OTHER_KEY }), TOKEN_PROGRAM, cbBTC)).toMatchObject({ ok: false, refusals: ["someone can still freeze it"] });
    // Another issuer's key is "any other key": a Wormhole token with Coinbase's key refuses.
    const weth = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
    expect(breakout(mintWith({ mintKey: BRIDGED_ISSUERS[weth].keys[0], freezeKey: BRIDGED_ISSUERS[weth].keys[0] }), TOKEN_PROGRAM, weth).ok).toBe(true);
    expect(breakout(mintWith({ mintKey: cb1 }), TOKEN_PROGRAM, weth).ok).toBe(false);
  });

  it("ORCA passes with its minter's key and refuses with a freeze authority; an unlisted mint with an authority refuses", () => {
    const ORCA = "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE";
    const key = PROGRAM_MINTERS[ORCA].key;
    expect(breakout(mintWith({ mintKey: key }), TOKEN_PROGRAM, ORCA)).toMatchObject({ ok: true, refusals: [] });
    expect(breakout(mintWith({ mintKey: key, freezeKey: key }), TOKEN_PROGRAM, ORCA)).toMatchObject({ ok: false, refusals: ["someone can still freeze it"] });
    expect(breakout(mintWith({ mintKey: OTHER_KEY }), TOKEN_PROGRAM, ORCA).ok).toBe(false);
    expect(breakout(mintWith({ mintKey: key }), TOKEN_PROGRAM, UNPINNED)).toMatchObject({ ok: false, refusals: ["someone can still mint more of it"] });
    expect(breakout(mintWith({ mintKey: BRIDGED_ISSUERS["cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij"].keys[0] }), TOKEN_PROGRAM, UNPINNED).ok).toBe(false);
    expect(breakout(mintWith(), TOKEN_PROGRAM, ORCA).ok).toBe(true); // no authorities: passes as before
  });

  it("refuses each of the six Token-2022 features the engine refuses; any other feature passes", () => {
    const cases: [string, { type: number; body: Uint8Array }][] = [
      ["transfer hook", { type: 14, body: new Uint8Array(64) }],
      ["permanent delegate", { type: 12, body: new Uint8Array(32) }],
      ["pausable", { type: 26, body: new Uint8Array(33) }],
      ["non-transferable", { type: 9, body: new Uint8Array(0) }],
      ["default account state: new accounts start frozen", { type: 6, body: Uint8Array.of(2) }],
      ["transfer fee over 1% (1.01%)", transferFee(101)],
    ];
    for (const [words, ext] of cases) {
      const v = breakout(mint2022([ext]));
      expect(v.ok, words).toBe(false);
      expect(v.refusals[0]).toContain(`Token-2022 ${words}`);
    }
    // At the limit, or harmless: passes.
    expect(breakout(mint2022([transferFee(100)])).ok).toBe(true);
    expect(breakout(mint2022([{ type: 6, body: Uint8Array.of(1) }])).ok).toBe(true); // default state: initialized
    for (const type of [3, 4, 10, 16, 18, 19, 25, 99]) expect(breakout(mint2022([{ type, body: new Uint8Array(8) }])).ok, `extension ${type}`).toBe(true);
  });

  it("no market tests: missing or thin market facts never refuse a Breakout copy (a plan's token check still refuses them)", () => {
    const thin: MarketFacts = { liquidityUsd: 10_000, poolCreatedAt: new Date().toISOString(), holders: 50, top10Pct: 90, categories: ["Tokenized Stock"] };
    for (const m of [null, thin]) {
      expect(breakout(mintWith(), TOKEN_PROGRAM, UNPINNED, m)).toMatchObject({ ok: true, cls: "thin" });
      expect(judgeToken(UNPINNED, mintFacts(TOKEN_PROGRAM, mintWith()), m, Date.now(), { plan: true }).ok).toBe(false);
    }
    expect(breakout(mintWith(), TOKEN_PROGRAM, UNPINNED, GOOD_MARKET).cls).toBe("deep"); // only where a sale's slippage starts
  });
});

async function rig() {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const desk = new Desk(new MapStore(), w, w.chain(), owner.address);
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t));
  await desk.tick();
  return { w, desk };
}
const row = (desk: Desk, seq: number) => desk.state().journal.find((e) => e.ticketId.startsWith(`tk:${seq}:opened`))!;

describe("a Breakout copy's buy, through the desk", () => {
  it("missing market facts no longer refuse it: bought", async () => {
    const { w, desk } = await rig();
    w.market = null;
    await desk.onEvents([pushEvent("opened", 400)]);
    await desk.tick();
    expect(row(desk, 400)).toMatchObject({ state: "landed" });
  });

  it("a round trip losing more than 1% refuses; under 1% buys", async () => {
    const { w, desk } = await rig();
    w.route = (p) => ({ price: p.inputMint === USDC_MINT ? 0.5 : 0.4925 }); // sell back 1.5% lower
    await desk.onEvents([pushEvent("opened", 401)]);
    await desk.tick();
    expect(row(desk, 401), JSON.stringify(row(desk, 401))).toMatchObject({ state: "refused", why: expect.stringMatching(/^depth test: buying and selling back at our size would lose 1\.\d+%, more than the 1% allowed$/) });
    w.route = (p) => ({ price: p.inputMint === USDC_MINT ? 0.5 : 0.4975 }); // 0.5% lower
    await desk.onEvents([pushEvent("opened", 402)]);
    await desk.tick();
    expect(row(desk, 402)).toMatchObject({ state: "landed" });
  });

  it("the buy asks Jupiter for at most 1% slippage; the sale keeps its own (from 3% or 5%, widening as before)", async () => {
    const { w, desk } = await rig();
    w.market = null; // thin: the cautious sale start
    await desk.onEvents([pushEvent("opened", 403)]);
    await desk.tick();
    const buys = w.asked.filter((p) => p.inputMint === USDC_MINT);
    expect(buys.length).toBeGreaterThan(0);
    expect(buys.every((p) => p.slippageBps === 100)).toBe(true);
    await desk.onEvents([pushEvent("closed", 403)]);
    await desk.tick();
    const sale = w.asked.filter((p) => p.inputMint === BREAKOUT_MINT).at(-1)!;
    expect(sale.slippageBps).toBe(sellStartBps("thin"));
    expect(sale.slippageBps).toBeGreaterThan(100);
  });

  it("the price vs Breakout's fill is 1.5% for every copy (no tiers), thin market facts or not", async () => {
    const { w, desk } = await rig();
    w.market = null;
    w.route = (p) => ({ price: p.inputMint === USDC_MINT ? 0.51 : 0.51 }); // we'd pay 2% over Breakout's 0.50
    await desk.onEvents([pushEvent("opened", 404)]);
    await desk.tick();
    expect(row(desk, 404)).toMatchObject({ state: "refused", why: expect.stringMatching(/^price rule: our price is 2\.\d+% above Breakout's fill \(limit 1\.5%\)/) });
  });

  it("ORE as Breakout bought it: its pinned key passes through the desk", async () => {
    const { w, desk } = await rig();
    w.prices_[ORE] = 0.5;
    w.mint = mintWith({ mintKey: ORE_KEY });
    await desk.onEvents([pushEvent("opened", 405, { mint: ORE, symbol: "ORE" })]);
    await desk.tick();
    expect(row(desk, 405)).toMatchObject({ state: "landed", mint: ORE });
  });
});

describe("plans are unchanged", () => {
  it("a plan's token check still refuses a thin token, and a plan's rule buy still runs the full token rules", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const store = new MapStore();
    const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
    await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
    await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [BREAKOUT_MINT] });
    await desk.tick();
    w.market = { liquidityUsd: 10_000, poolCreatedAt: new Date(w.clock).toISOString(), holders: 50, top10Pct: 90, categories: [] };
    const p = await desk.previewTokens([BREAKOUT_MINT]);
    expect((p.body.tokens as { ok: boolean; why: string }[])[0]).toMatchObject({ ok: false, why: expect.stringMatching(/thin: liquidity/) });
    // A rule buy of a token with a mint authority: the plan's words, as before.
    w.market = GOOD_MARKET;
    w.mint = mintData({ mintAuthority: true });
    const pr = await desk.previewRule({ rule: { scope: { kind: "token", mint: BREAKOUT_MINT, symbol: "BRK" }, trigger: { kind: "price_below", usd: 0.55 }, action: { kind: "buy", usd: 3 }, once: true } });
    const id = ((await desk.saveRule(pr.body.previewId)).body.rule as FollowRule).id;
    await desk.tick();
    await desk.tick();
    expect(desk.state().journal.find((e) => e.ruleId === id && e.side === "buy")).toMatchObject({ state: "refused", why: "token rules: not clean: someone can still mint more" });
  });
});
