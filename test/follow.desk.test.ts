// The follow desk end to end in Node: the real Desk with the stand-in chain and an in-memory outside world (balances,
// prices, Jupiter's recorded route moved onto the vault, Solana's answers and their faults). Every transaction is
// really built, checked and signed by a throwaway Chief key; "sending" moves the fake balances.
import { describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type FollowAccount, type FollowEvent, type FollowState } from "../src/core/follow/contract";
import { Desk, DESK_PASS_MS, STOPPED_PASS_MS, type DeskStore } from "../src/core/follow/desk";
import { fakeEffect } from "../src/core/follow/fakeChain";
import { USDC_MINT } from "../src/core/jupiter";
import { BREAKOUT_MINT, FakeDeskWorld, mintData, pushEvent, siteBody, siteCard } from "./e2e/support/follow";
import { newKey, signWire, type TestKey } from "./e2e/support/keys";

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}

type Rig = { w: FakeDeskWorld; desk: Desk; store: MapStore; owner: TestKey; account: FollowAccount; again(): Desk };

/** An owner with a set-up, funded ($100) follow account, and a first pass done (the site read once). */
async function rig(o: { deposit?: number } = {}): Promise<Rig> {
  const w = await FakeDeskWorld.create();
  const store = new MapStore();
  const owner = await newKey();
  const chain = w.chain();
  const desk = new Desk(store, w, chain, owner.address);
  expect((await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE)).status).toBe(200);
  const s = await desk.prepareSetup({ depositUsd: o.deposit ?? 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const signed = await Promise.all((s.body.transactions as string[]).map((t) => signWire(t, owner)));
  const sub = await desk.submitSetup(s.body.setupId, signed);
  expect(sub.status, JSON.stringify(sub.body)).toBe(200);
  await desk.tick();
  const account = desk.state().account!;
  return { w, desk, store, owner, account, again: () => new Desk(store, w, chain, owner.address) };
}

async function push(r: Rig, ...events: FollowEvent[]) {
  await r.desk.onEvents(events);
  await r.desk.tick();
  return r.desk.state();
}
const journalOf = (s: FollowState, ticketPart: string) => s.journal.filter((e) => e.ticketId.includes(ticketPart));
const swaps = (w: FakeDeskWorld) => w.sent.filter((x) => x.effect?.kind === "swap");

describe("the follow desk", () => {
  it("copies a buy: token rules, size, price rule, sell probe, then a checked swap signed by the Chief key", async () => {
    const r = await rig();
    const s = await push(r, pushEvent("opened", 100));
    const buy = journalOf(s, "tk:100:opened")[0];
    expect(buy, JSON.stringify(s.journal)).toMatchObject({ action: "BUY", side: "buy", state: "landed", usd: 5, mint: BREAKOUT_MINT });
    expect(s.positions[0]).toMatchObject({ tradeSeq: 100, heldRaw: "10000000", costUsd: 5, status: "open", traderEntryUsd: 0.5, decimals: 6 });
    expect(r.w.bal(r.account.vault, USDC_MINT)).toBe(95_000_000n);
    // One swap sent, signed by the Chief key, carrying the ticket's memo; the probe was simulated, never sent.
    expect(swaps(r.w)).toHaveLength(1);
    expect(swaps(r.w)[0].effect).toMatchObject({ side: "buy", in: USDC_MINT, out: BREAKOUT_MINT, in_amount: "5000000" });
    expect(r.w.sent.some((x) => x.effect?.kind === "probe")).toBe(false);
    expect(buy.signature).toBe(swaps(r.w)[0].signature);
    expect(s.results).toEqual([]);
  });

  it("sells the same share of what is held on a part sale, then everything on the exit", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 101));
    let s = await push(r, pushEvent("exit_partial", 101, { sharePct: 40 }));
    expect(journalOf(s, "exit_partial")[0], JSON.stringify(s.journal)).toMatchObject({ action: "SELL_PART", state: "landed", usd: 2 });
    expect(s.positions[0]).toMatchObject({ heldRaw: "6000000", status: "open", realizedUsd: 2 });
    s = await push(r, pushEvent("exit_started", 101));
    expect(journalOf(s, "exit_started")[0]).toMatchObject({ action: "SELL_ALL", state: "landed", usd: 3 });
    expect(s.positions[0]).toMatchObject({ heldRaw: "0", status: "closed", realizedUsd: 5 });
    // The close that follows continues that exit: nothing more is sold.
    const sent = r.w.sent.length;
    s = await push(r, pushEvent("closed", 101));
    expect(r.w.sent.length).toBe(sent);
    expect(r.w.bal(r.account.vault, BREAKOUT_MINT)).toBe(0n);
  });

  it("from the site: a close seen without an exit start sells everything, and the push never doubles it", async () => {
    const r = await rig();
    r.w.site = siteBody([siteCard(102)]);
    let s = (await r.desk.tick(), r.desk.state());
    expect(journalOf(s, "tk:102:opened")[0]).toMatchObject({ state: "landed" });
    // The same opening arriving by push afterwards is a duplicate.
    s = await push(r, pushEvent("opened", 102));
    expect(swaps(r.w)).toHaveLength(1);
    r.w.site = siteBody([siteCard(102, { open: false, closedAt: new Date().toISOString(), exitReason: "take_profit", exit: 0.6 })]);
    await r.desk.tick();
    s = r.desk.state();
    expect(journalOf(s, "tk:102:closed")[0], JSON.stringify(s.journal)).toMatchObject({ action: "SELL_ALL", state: "landed" });
    expect(s.positions[0].status).toBe("closed");
    expect(s.results[0]).toMatchObject({ tradeSeq: 102, breakout: { inUsd: 100 }, mine: { costUsd: 5, realizedUsd: 5, missed: false } });
  });

  it("backstop: sells after three checks in a row 2% or more under the stop", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 103));
    r.w.prices_[BREAKOUT_MINT] = 0.44; // stop 0.45: 2.2% under
    await r.desk.tick();
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1);
    await r.desk.tick();
    const s = r.desk.state();
    expect(swaps(r.w)).toHaveLength(2);
    expect(journalOf(s, "bs:103:stop").map((e) => e.state)).toEqual(["landed", "note"]);
    expect(s.positions[0].status).toBe("closed");
  });

  it("backstop: a price back over the line resets the count", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 104));
    r.w.prices_[BREAKOUT_MINT] = 0.44;
    await r.desk.tick();
    await r.desk.tick();
    r.w.prices_[BREAKOUT_MINT] = 0.445; // only 1.1% under
    await r.desk.tick();
    r.w.prices_[BREAKOUT_MINT] = 0.44;
    await r.desk.tick();
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1);
  });

  it("backstop: sells 60 minutes past Breakout's time limit with no exit seen", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 105, { plan: { stopUsd: 0.45, targetUsd: 0.6, exitBy: new Date(r.w.clock + 60_000).toISOString(), trailBps: null } }));
    r.w.clock += 60 * 60_000;
    await r.desk.tick();
    expect(swaps(r.w)).toHaveLength(1);
    r.w.clock += 2 * 60_000;
    await r.desk.tick();
    const s = r.desk.state();
    expect(journalOf(s, "bs:105:time")[0]).toMatchObject({ state: "landed", action: "SELL_ALL" });
  });

  it("misses a buy over 5 minutes old, and a buy whose exit already started; never chased", async () => {
    const r = await rig();
    let s = await push(r, pushEvent("opened", 106, { at: new Date(r.w.clock - 6 * 60_000).toISOString() }));
    expect(journalOf(s, "tk:106")[0]).toMatchObject({ state: "missed" });
    expect(journalOf(s, "tk:106")[0].why).toMatch(/over 5 minutes old/);
    s = await push(r, pushEvent("opened", 107), pushEvent("exit_started", 107));
    expect(journalOf(s, "tk:107:opened")[0]).toMatchObject({ state: "missed", why: "Breakout's exit had already started" });
    expect(swaps(r.w)).toHaveLength(0);
    expect(s.results).toEqual([]);
  });

  it("a buy refused by Solana twice is missed after its one more try", async () => {
    const r = await rig();
    r.w.sendPlan = ["refused", "refused"];
    let s = await push(r, pushEvent("opened", 108));
    expect(journalOf(s, "tk:108").map((e) => e.state)).toEqual(["failed", "failed"]);
    await r.desk.tick();
    s = r.desk.state();
    expect(journalOf(s, "tk:108")[0]).toMatchObject({ state: "missed" });
    expect(journalOf(s, "tk:108")[0].why).toMatch(/one more try/);
    expect(s.positions).toEqual([]);
  });

  it("buys nothing while paused (by the owner, or by Breakout's desk); sells go on", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 109));
    await r.desk.setSettings({ ...r.desk.state().settings, paused: true });
    let s = await push(r, pushEvent("opened", 110));
    expect(s.status).toBe("paused");
    expect(journalOf(s, "tk:110")[0]).toMatchObject({ state: "skipped" });
    s = await push(r, pushEvent("closed", 109));
    expect(journalOf(s, "tk:109:closed")[0]).toMatchObject({ state: "landed" });
    await r.desk.setSettings({ ...s.settings, paused: false });
    s = await push(r, pushEvent("paused", 0), pushEvent("opened", 111));
    expect(journalOf(s, "tk:111")[0]).toMatchObject({ state: "skipped", why: "Breakout's desk is paused: no new buys" });
    s = await push(r, pushEvent("resumed", 0), pushEvent("opened", 112));
    expect(journalOf(s, "tk:112")[0]).toMatchObject({ state: "landed" });
  });

  it("refuses a token that fails the token rules", async () => {
    const r = await rig();
    r.w.mint = mintData({ mintAuthority: true });
    const s = await push(r, pushEvent("opened", 113));
    expect(journalOf(s, "tk:113")[0]).toMatchObject({ state: "refused", why: "token rules: not clean: someone can still mint more" });
    expect(r.w.calls.jupiter).toBe(0);
  });

  it("no working sell, no buy: a failed sell probe refuses the buy", async () => {
    const r = await rig();
    r.w.failSim = (e) => (e?.kind === "probe" ? "the sell permission refused the sale" : null);
    const s = await push(r, pushEvent("opened", 114));
    expect(journalOf(s, "tk:114")[0].why).toMatch(/^sell probe failed: selling it back through the sell permission would fail/);
    expect(swaps(r.w)).toHaveLength(0);
    // No sell route at all is a failed probe too.
    const r2 = await rig();
    r2.w.route = (p) => (p.inputMint === USDC_MINT ? { price: 0.5 } : null);
    const s2 = await push(r2, pushEvent("opened", 115));
    expect(journalOf(s2, "tk:115")[0].why).toMatch(/^sell probe failed: Jupiter found no sell route/);
  });

  it("refuses a buy priced more than 1.5% above Breakout's fill", async () => {
    const r = await rig();
    r.w.route = () => ({ price: 0.52 });
    const s = await push(r, pushEvent("opened", 116));
    expect(journalOf(s, "tk:116")[0]).toMatchObject({ state: "refused" });
    expect(journalOf(s, "tk:116")[0].why).toMatch(/^price rule: our price is 4\.00% above/);
  });

  it("sizes within the limits: most held at once and per day", async () => {
    const r = await rig();
    await r.desk.setSettings({ perTradeUsd: 6, sharePct: null, minUsd: 1, maxOpenUsd: 10, perDayUsd: 20, paused: false });
    let s = await push(r, pushEvent("opened", 117), pushEvent("opened", 118));
    expect(journalOf(s, "tk:117")[0]).toMatchObject({ state: "landed", usd: 6 });
    expect(journalOf(s, "tk:118")[0]).toMatchObject({ state: "landed", usd: 4 });
    s = await push(r, pushEvent("opened", 119));
    expect(journalOf(s, "tk:119")[0].why).toMatch(/too small: your most held at once leaves \$0\.00/);
  });

  it("when the day's CoinGecko budget is used up: no CoinGecko call, no buy, a note; sells go on", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 120));
    r.w.budgetOut = true;
    const cg = r.w.calls.cg;
    let s = await push(r, pushEvent("opened", 121));
    expect(r.w.calls.cg).toBe(cg);
    expect(journalOf(s, "tk:121")[0]).toMatchObject({ state: "skipped", why: "the day's CoinGecko budget is used up, so the token can't be checked" });
    expect(s.journal.some((e) => e.ticketId.startsWith("note:budget"))).toBe(true);
    s = await push(r, pushEvent("closed", 120));
    expect(journalOf(s, "tk:120:closed")[0]).toMatchObject({ state: "landed" });
  });

  it("after a restart, a sent buy whose answer was lost is looked up and recorded, never sent again", async () => {
    const r = await rig();
    r.w.sendPlan = ["lost"];
    let s = await push(r, pushEvent("opened", 122));
    const claim = journalOf(s, "tk:122")[0];
    expect(claim).toMatchObject({ state: "unknown" });
    expect(s.positions).toEqual([]);
    // It did land (Solana just didn't say so in time).
    r.w.landed.set(claim.signature!, true);
    r.w.apply(r.w.sent.find((x) => x.signature === claim.signature)!.effect);
    const sent = r.w.sent.length;
    const desk = r.again();
    await desk.tick();
    s = desk.state();
    expect(r.w.sent.length).toBe(sent);
    expect(journalOf(s, "tk:122")).toEqual([expect.objectContaining({ state: "landed", signature: claim.signature })]);
    expect(s.positions[0]).toMatchObject({ tradeSeq: 122, heldRaw: "10000000" });
  });

  it("after a restart, a claim that never landed (blockhash expired) is marked so; its one more try is a new transaction", async () => {
    const r = await rig();
    r.w.sendPlan = ["lost"];
    let s = await push(r, pushEvent("opened", 123));
    const claim = journalOf(s, "tk:123")[0];
    r.w.expiredBlockhash = true;
    const desk = r.again();
    await desk.tick();
    s = desk.state();
    const rows = journalOf(s, "tk:123");
    expect(rows.find((e) => e.signature === claim.signature)).toMatchObject({ state: "failed", why: "it never landed (its blockhash expired); nothing was resent" });
    expect(r.w.sent.filter((x) => x.signature === claim.signature)).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "landed" });
    expect(rows[0].signature).not.toBe(claim.signature);
  });

  it("never two sells in flight: a sale whose answer was lost waits to be looked up", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 124));
    r.w.sendPlan = ["lost"];
    let s = await push(r, pushEvent("closed", 124));
    expect(journalOf(s, "tk:124:closed")[0]).toMatchObject({ state: "unknown" });
    const sent = r.w.sent.length;
    await r.desk.tick();
    expect(r.w.sent.length).toBe(sent); // still unknown, blockhash still valid: no second sale
    r.w.expiredBlockhash = true;
    await r.desk.tick(); // never landed: a fresh sale
    s = r.desk.state();
    expect(journalOf(s, "tk:124:closed")[0]).toMatchObject({ state: "landed" });
    expect(s.positions[0].status).toBe("closed");
  });

  it("sells at a strange price only after holding it twice, and notes an unlanded sale as urgent after 5 minutes", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 125));
    r.w.prices_[BREAKOUT_MINT] = 0.3; // 40% under our price and 33% under the stop
    r.w.sendPlan = ["refused", "refused", "refused"];
    let s = await push(r, pushEvent("exit_started", 125));
    const rows = journalOf(s, "tk:125:exit_started");
    expect(rows.at(-1)!.why).toMatch(/^held: the quote is 40% under our buy price/);
    expect(rows[0]).toMatchObject({ state: "failed" }); // third try of the pass: sent (and refused)
    r.w.clock += 6 * 60_000;
    await r.desk.tick();
    s = r.desk.state();
    expect(journalOf(s, "tk:125:exit_started").some((e) => /^URGENT: this sale has not landed in 6 minutes/.test(e.why ?? ""))).toBe(true);
    expect(s.positions[0].status).toBe("closed");
  });

  it("a sale that would fail in simulation is tried again with a fresh route, never given up", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 126));
    let fails = 2;
    r.w.failSim = (e) => (e?.kind === "swap" && e.side === "sell" && fails-- > 0 ? "slippage exceeded" : null);
    const s = await push(r, pushEvent("closed", 126));
    expect(journalOf(s, "tk:126:closed")[0]).toMatchObject({ state: "landed" });
    // Noted once, not once per try.
    expect(journalOf(s, "tk:126:closed").filter((e) => e.state === "note" && /would fail right now/.test(e.why ?? ""))).toHaveLength(1);
  });

  it("leaves crumbs alone: under 0.5% of a position is not sold", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 127));
    r.w.setBal(r.account.vault, BREAKOUT_MINT, 40_000n); // 0.4% of 10 tokens is left
    const sent = r.w.sent.length;
    const s = await push(r, pushEvent("closed", 127));
    expect(r.w.sent.length).toBe(sent);
    expect(journalOf(s, "tk:127:closed")[0]).toMatchObject({ state: "skipped", why: "nothing left to sell" });
    expect(s.positions[0].status).toBe("closed");
  });

  it("stops trading when the stop flag is up", async () => {
    const r = await rig();
    r.w.flags.add(r.account.stopFlag);
    const s = await push(r, pushEvent("opened", 128));
    expect(s.status).toBe("stopped");
    expect(swaps(r.w)).toHaveLength(0);
    // The buy is told so at once, not missed later; passes go on every 5 minutes to see the flag come down.
    expect(journalOf(s, "tk:128")[0]).toMatchObject({ state: "skipped", side: "buy", why: "the stop flag is raised: no buys" });
    expect(r.desk.wantsPasses()).toBe(true);
    expect((await r.desk.tick()).next).toBe(r.w.clock + STOPPED_PASS_MS);
    r.w.flags.delete(r.account.stopFlag);
    expect((await r.desk.tick()).next).toBe(r.w.clock + DESK_PASS_MS);
    expect(r.desk.state().status).toBe("watching");
  });

  it("asks Jupiter for routes of at most 14 accounts and never through Manifest, on all three calls", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 150));
    let fails = 1;
    r.w.failSim = (e) => (e?.kind === "swap" && e.side === "sell" && fails-- > 0 ? "a pool failed" : null);
    await push(r, pushEvent("closed", 150));
    expect(r.w.asked.map((p) => [p.inputMint === USDC_MINT ? "buy" : "sell", p.maxAccounts, p.sharedAccounts])).toEqual([["buy", 14, true], ["sell", 14, true], ["sell", 14, true], ["sell", 14, true]]);
    expect(r.w.asked.every((p) => p.excludeDexes?.includes("Manifest"))).toBe(true);
    // A pool that failed is avoided next try, alongside Manifest.
    expect(r.w.asked[3].excludeDexes!.length).toBeGreaterThan(1);
  });

  /** The on-chain part, but "too large" whenever the last route asked for was wider than `fits` accounts. */
  function tightChain(r: Rig, fits: number, where: "probe" | "sell") {
    const chain = r.w.chain();
    const last = () => r.w.asked.at(-1)?.maxAccounts ?? 99;
    const tooLarge = () => {
      throw new Error("transaction too large: 1319 bytes (the limit is 1232)");
    };
    return new Desk(r.store, r.w, {
      setup: chain.setup.bind(chain),
      read: chain.read.bind(chain),
      ownerAction: chain.ownerAction.bind(chain),
      policyProbe: async (o) => (where === "probe" && last() > fits ? tooLarge() : chain.policyProbe(o)),
      policySwap: async (o) => (where === "sell" && o.side === "sell" && last() > fits ? tooLarge() : chain.policySwap(o)),
    }, r.owner.address);
  }

  it("too large: asks Jupiter once more with routes of at most 10 accounts before refusing a buy", async () => {
    const r = await rig();
    const desk = tightChain(r, 10, "probe");
    await desk.onEvents([pushEvent("opened", 151)]);
    await desk.tick();
    let s = desk.state();
    expect(journalOf(s, "tk:151")[0]).toMatchObject({ state: "landed" });
    expect(r.w.asked.map((p) => p.maxAccounts)).toEqual([14, 14, 10, 10]);
    // Too large even at 10: refused, and not tried a third time.
    const tighter = tightChain(r, 5, "probe");
    r.w.asked = [];
    await tighter.onEvents([pushEvent("opened", 152)]);
    await tighter.tick();
    s = tighter.state();
    expect(journalOf(s, "tk:152")[0].state).toBe("refused");
    expect(journalOf(s, "tk:152")[0].why).toMatch(/^the swap does not fit one transaction, even with Jupiter's routes of at most 10 accounts/);
    expect(r.w.asked.map((p) => p.maxAccounts)).toEqual([14, 14, 10, 10]);
  });

  it("too large: a sale asks Jupiter for routes of at most 10 accounts and goes on", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 153));
    const desk = tightChain(r, 10, "sell");
    r.w.asked = [];
    await desk.onEvents([pushEvent("closed", 153)]);
    await desk.tick();
    const s = desk.state();
    expect(journalOf(s, "tk:153:closed")[0]).toMatchObject({ state: "landed" });
    expect(r.w.asked.map((p) => p.maxAccounts)).toEqual([14, 10]);
    expect(journalOf(s, "tk:153:closed").some((e) => e.state === "note" && /did not fit one transaction/.test(e.why ?? ""))).toBe(true);
  });

  it("checks what the on-chain part built before the Chief key signs (who pays, the memo)", async () => {
    const r = await rig();
    const chain = r.w.chain();
    const bad = new Desk(r.store, r.w, { ...chain, setup: chain.setup.bind(chain), read: chain.read.bind(chain), ownerAction: chain.ownerAction.bind(chain), policyProbe: chain.policyProbe.bind(chain), policySwap: async (o) => chain.policySwap({ ...o, memo: `${o.memo} extra` }) }, r.owner.address);
    await bad.onEvents([pushEvent("opened", 129)]);
    await bad.tick();
    const s = bad.state();
    expect(journalOf(s, "tk:129")[0].why).toMatch(/the on-chain part's transaction failed our checks: It does not carry this ticket's memo exactly once/);
    expect(swaps(r.w)).toHaveLength(0);
  });

  it("claims every buy and sale in the journal, with its signature, before it is sent", async () => {
    const r = await rig();
    const seen: string[] = [];
    r.w.beforeSend = (sig) => {
      const row = r.desk.state().journal.find((e) => e.signature === sig);
      seen.push(`${row?.side}:${row?.state}`);
    };
    await push(r, pushEvent("opened", 132));
    await push(r, pushEvent("closed", 132));
    expect(seen).toEqual(["buy:claimed", "sell:claimed"]);
  });

  it("keeps notes apart from outcomes: a note never carries a signature, and \"unknown\" always does", async () => {
    const r = await rig();
    await push(r, pushEvent("paused", 0), pushEvent("resumed", 0), pushEvent("opened", 133));
    r.w.prices_[BREAKOUT_MINT] = 0.3; // a strange price: held twice, with a note
    r.w.sendPlan = ["refused", "refused", "refused"];
    await push(r, pushEvent("exit_started", 133));
    r.w.clock += 6 * 60_000; // urgent
    await r.desk.tick();
    r.w.budgetOut = true;
    await push(r, pushEvent("opened", 134));
    const s = r.desk.state();
    const notes = s.journal.filter((e) => e.state === "note");
    expect(notes.map((e) => e.why!.slice(0, 22))).toEqual(expect.arrayContaining(["Breakout's desk paused", "Breakout's desk resumed", "held: the quote is 40%", "URGENT: this sale has n", "Note: the day's CoinGe"].map((x) => x.slice(0, 22))));
    expect(notes.every((e) => e.signature === null)).toBe(true);
    expect(s.journal.filter((e) => e.state === "unknown").every((e) => e.signature !== null)).toBe(true);
  });

  it("shows what the vault holds, USDC first, each priced (or null) with its mint's decimals", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 135));
    const gift = "Gift1111111111111111111111111111111111111111";
    r.w.setBal(r.account.vault, gift, 7_000_000_000n);
    r.w.mint = mintData({ decimals: 9 });
    await r.desk.tick();
    expect(r.desk.state().vaultBalances).toEqual([
      { mint: USDC_MINT, symbol: "USDC", decimals: 6, amountRaw: "95000000", usd: 95 },
      { mint: BREAKOUT_MINT, symbol: "BRK", decimals: 6, amountRaw: "10000000", usd: 5 },
      { mint: gift, symbol: null, decimals: 9, amountRaw: "7000000000", usd: null },
    ]);
  });

  it("keeps the money controls open when the warning needs accepting again; only setup and new buys wait", async () => {
    const r = await rig();
    await push(r, pushEvent("opened", 136));
    // A new wording version: the stored acceptance is an old one (or missing).
    const d = JSON.parse(r.store.get("desk")!);
    d.accepted = { at: d.accepted.at, version: ACCEPT_VERSION - 1 };
    r.store.put("desk", JSON.stringify(d));
    let s = await push(r, pushEvent("opened", 137));
    expect(journalOf(s, "tk:137")[0]).toMatchObject({ state: "skipped" });
    expect(journalOf(s, "tk:137")[0].why).toMatch(/new wording to accept/);
    // Sells go on, pausing works, and the owner's stop is built and sent.
    s = await push(r, pushEvent("closed", 136));
    expect(journalOf(s, "tk:136:closed")[0]).toMatchObject({ state: "landed" });
    expect((await r.desk.setSettings({ paused: true })).body.settings).toMatchObject({ paused: true, perTradeUsd: 5 });
    const built = await r.desk.prepareOwnerAction({ kind: "stop" });
    expect(built.status).toBe(200);
    const sent = await r.desk.submitOwnerAction(built.body.actionId, await signWire(built.body.transaction as string, r.owner));
    expect(sent.body).toMatchObject({ ok: true, confirmed: true });
    expect(r.desk.state().status).toBe("stopped");
    d.accepted = null;
    d.account = null;
    r.store.put("desk", JSON.stringify(d));
    expect((await r.desk.prepareSetup({ depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 })).status).toBe(409);
  });

  it("a partial settings change (only paused) keeps every other setting", async () => {
    const r = await rig();
    await r.desk.setSettings({ perTradeUsd: 7, sharePct: 10, minUsd: 2, maxOpenUsd: 20, perDayUsd: 30, paused: false });
    expect((await r.desk.setSettings({ paused: true })).body.settings).toEqual({ perTradeUsd: 7, sharePct: 10, minUsd: 2, maxOpenUsd: 20, perDayUsd: 30, paused: true });
  });

  it("never acts on what Breakout did before the account was set up", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const store = new MapStore();
    const desk = new Desk(store, w, w.chain(), owner.address);
    // No pass runs before setup (no alarm without an account): the push alone must not leave anything queued.
    expect(await desk.onEvents([pushEvent("opened", 130)])).toEqual({ accepted: 0 });
    w.site = siteBody([siteCard(131)]); // already open when the desk first reads the site: never bought either
    await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
    const s = await desk.prepareSetup({ depositUsd: 50, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
    await desk.submitSetup(s.body.setupId, await Promise.all((s.body.transactions as string[]).map((t) => signWire(t, owner))));
    await desk.tick();
    expect(desk.state().journal).toEqual([]);
    expect(swaps(w)).toHaveLength(0);
  });

  it("setup: refuses a signed copy that differs from what was built, a reused setup, and one paid by someone else", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const desk = new Desk(new MapStore(), w, w.chain(), owner.address);
    expect((await desk.prepareSetup({ depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 })).status).toBe(409); // not accepted yet
    expect((await desk.accept(ACCEPT_VERSION, "I understand")).status).toBe(400);
    await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
    expect((await desk.prepareSetup({ depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 50 })).status).toBe(400);
    const s = await desk.prepareSetup({ depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 });
    const txs = s.body.transactions as string[];
    // Step 1's transaction in place of step 2's.
    const swapped = [await signWire(txs[0], owner), await signWire(txs[0], owner)];
    expect((await desk.submitSetup(s.body.setupId, swapped)).body.error).toMatch(/your wallet changed the transaction/);
    expect((await desk.submitSetup(s.body.setupId, [txs[0], txs[1]])).body.error).toBe("the transaction is not signed");
    // Another wallet's setup, signed by that wallet.
    const other = await newKey();
    const theirs = (await w.chain().setup({ owner: other.address, chiefKey: w.chiefKey, depositUsdcRaw: 1n, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 })).transactions;
    expect((await desk.submitSetup(s.body.setupId, await Promise.all(theirs.map((t) => signWire(t, other))))).body.error).toBe("the transaction is not paid by your wallet");
    expect(w.sent).toHaveLength(0);
    const good = await Promise.all(txs.map((t) => signWire(t, owner)));
    expect((await desk.submitSetup(s.body.setupId, good)).status).toBe(200);
    expect((await desk.submitSetup(s.body.setupId, good)).status).toBe(409);
    expect(w.bal(desk.state().account!.vault, USDC_MINT)).toBe(10_000_000n);
    expect(w.sent.map((x) => fakeEffect(x.wire)?.kind)).toEqual(["setup", "setup"]);
  });
});
