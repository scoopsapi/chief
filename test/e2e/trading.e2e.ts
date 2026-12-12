// "Your trading", end to end: the owner's agent reads their trades once a day when they open their page; the example
// wallets (the demo and the samples) are read the same way, once a day, when someone opens them, read-only and worded
// for "this wallet", paid from the looks-at-others share; never for a read-only look at any other address or anyone
// else; "Turn on" saves exactly the rule the server stored with its suggestion, whatever the request carries; Claude
// failing leaves the template wording.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChiefState, StandingOrder, TradingAnalysis } from "../../src/core/types";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { botTrader, ordinaryTrader, tradingMint } from "./support/trading";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";
import { TRADING_VERSION } from "../../src/core/tradingFresh";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const TRADES_PATH = (w: string) => `/api/v3/onchain/networks/solana/wallets/${w}/trades`;
const tradesCalls = (w: string) => world.requests.filter((r) => r.service === "coingecko" && new URL(r.url).pathname === TRADES_PATH(w));

/** A signed-in owner with an ordinary trader's history, before they open their page. */
async function owner() {
  const key = await newKey();
  await standardWallet(world, key.address);
  ordinaryTrader(world, key.address);
  const { cookie } = await chief.signInAndFirstRun(key);
  return { key, cookie };
}

/** The owner opens their page; waits for the reading that open asks for. */
async function openAndRead(name: string, cookie: string, pred: (t: TradingAnalysis) => boolean = () => true): Promise<ChiefState> {
  const r = await chief.post("/api/agent/seen", {}, cookie);
  expect(r.status).toBe(200);
  return chief.waitForState(name, (s) => !!s.trading && pred(s.trading), 30_000);
}

const suggestionsOf = (s: ChiefState) => (s.trading?.findings ?? []).flatMap((f) => (f.suggestion ? [f.suggestion] : []));

describe("your trading, for the owner", () => {
  it("is read when the owner opens their page (not at sign-in), from one page of trades and their profit and loss", async () => {
    const { key, cookie } = await owner();
    expect(tradesCalls(key.address)).toHaveLength(0); // signing in and the regular check never read trades
    const from = world.mark();
    const s = await openAndRead(key.address, cookie);
    const t = s.trading!;
    expect(t.status).toBe("ok");
    expect(t.trades).toBe(10);
    expect(t.window).toMatchObject({ complete: true, days: 30 }); // 30 at any hour, though the read starts at midnight UTC
    expect(t.findings.map((f) => f.id)).toEqual(["win_rate", "concentration"]);
    expect(t.wording).toBe("claude");
    expect(t.findings[0].line).toMatch(/^Something stood out here: 2\.$/); // Claude's words, code's number
    expect(suggestionsOf(s).map((x) => x.rule)).toEqual([
      { type: "drawdown_from_cost", scope: { kind: "any_token" }, pct: 30 },
      { type: "max_share", scope: { kind: "any_token" }, maxPct: 30 },
    ]);
    // The calls: one page of trades (300 a page, from 30 days back to today), one profit and loss, one price call.
    const trades = tradesCalls(key.address);
    expect(trades).toHaveLength(1);
    const q = new URL(trades[0].url).searchParams;
    expect(q.get("per_page")).toBe("300");
    const days = (Date.parse(q.get("to")!) - Date.parse(q.get("from")!)) / 86400_000;
    expect(days).toBe(30);
    const cg = world.since(from, "coingecko").map((r) => new URL(r.url).pathname);
    expect(cg.filter((p) => p.endsWith("/pnl"))).toHaveLength(1);
    expect(cg.filter((p) => p.includes("/token_price/"))).toHaveLength(1);
    expect(t.calls.map((c) => c.path)).toEqual(expect.arrayContaining(["/onchain/networks/solana/wallets/{address}/trades", "/onchain/wallets/{address}/pnl"]));
    // No address or key ever in what the page is sent about the calls.
    expect(JSON.stringify(t.calls)).not.toContain(key.address);
  });

  it("is read at most once a day: more opens read nothing; a day later the next open reads again", async () => {
    const { key, cookie } = await owner();
    const first = (await openAndRead(key.address, cookie)).trading!;
    const claudeBefore = world.tradingRequests.length;
    for (let i = 0; i < 3; i++) await chief.post("/api/agent/seen", {}, cookie);
    await sleep(5_000); // longer than the 3 s the open waits before reading
    expect(tradesCalls(key.address)).toHaveLength(1);
    expect(world.tradingRequests.length).toBe(claudeBefore);
    expect((await chief.state(key.address)).trading!.at).toBe(first.at);
    // TEST-ONLY time travel: the last reading was 25 hours ago.
    await chief.agentKv(key.address, "tradingAt", new Date(Date.now() - 25 * 3600_000).toISOString());
    const again = await openAndRead(key.address, cookie, (t) => t.at !== first.at);
    expect(again.trading!.status).toBe("ok");
    expect(tradesCalls(key.address)).toHaveLength(2);
  });

  it("a reading saved under the old wording is read again on the next open, never shown beside the new", async () => {
    const { key, cookie } = await owner();
    const first = (await openAndRead(key.address, cookie)).trading!;
    expect(first.v).toBe(TRADING_VERSION);
    // A reading from before the wording changed (version 1), read just now: not due by the clock, due by its version.
    for (let tries = 1; ; tries++) {
      try {
        await chief.patchState(key.address, (st) => ({ ...st, trading: { ...st.trading!, v: 1 } }));
        break;
      } catch (e) {
        if (tries >= 4 || !/active references/.test((e as Error).message)) throw e;
        await sleep(3_000);
      }
    }
    const again = await openAndRead(key.address, cookie, (t) => t.v === TRADING_VERSION && t.at !== first.at);
    expect(again.trading!.status).toBe("ok");
    expect(tradesCalls(key.address)).toHaveLength(2);
  });

  it("when CoinGecko's profit and loss lists only part of the tokens, there is no all-time line; the 30 days' findings stay", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    ordinaryTrader(world, key.address);
    world.pnlTotal.set(key.address, 900); // 7 listed, best first, of 900
    const { cookie } = await chief.signInAndFirstRun(key);
    const t = (await openAndRead(key.address, cookie)).trading!;
    expect(t.status).toBe("ok");
    expect(t.pnlPartial).toBe(true);
    expect(t.findings.map((f) => f.id)).toEqual(["concentration"]);
  });

  it("Claude failing leaves the template wording, with the same numbers", async () => {
    const { key, cookie } = await owner();
    world.tradingClaude = () => ({ status: 529, error: "overloaded" });
    try {
      const t = (await openAndRead(key.address, cookie)).trading!;
      expect(t.status).toBe("ok");
      expect(t.wording).toBe("template");
      expect(t.findings[0].line).toMatch(/^On average you lost more on a losing token than you made on a winner \(\$103\.33 against \$45\.00\): all time, the 5 tokens you bought and sold came to −\$[\d,.]+, with 2 ahead\.$/);
      expect(t.findings[1].line).toBe("One token took most of what you spent on buys: BIG, $600.00 of $1,100.00 (55%).");
      expect(t.calls.some((c) => c.source === "claude" && c.status !== 200)).toBe(true);
    } finally {
      world.tradingClaude = (await import("./support/world")).compliantTradingClaude();
    }
  });

  it("a wallet that trades like a bot gets a plain line instead of findings, after at most five pages and no price call", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    botTrader(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const t = (await openAndRead(key.address, cookie)).trading!;
    expect(t.status).toBe("bot");
    expect(t.reason).toMatch(/^Your wallet trades like a bot, about [\d,]+ trades a day, so Chief doesn't read habits from it\.$/);
    expect(t.findings).toEqual([]);
    expect(tradesCalls(key.address)).toHaveLength(5); // 1,600 swaps: five pages of 300, the rest left unread
    expect(t.window?.complete).toBe(false);
    expect(t.calls.some((c) => c.path.includes("token_price"))).toBe(false);
  });

  it("CoinGecko failing reads as unavailable and never replaces a good reading; the next open an hour later tries again", async () => {
    const { key, cookie } = await owner();
    const good = (await openAndRead(key.address, cookie)).trading!;
    const fail = ({ url }: { url: URL }) => (url.pathname === TRADES_PATH(key.address) ? new Response("down", { status: 500 }) : undefined);
    world.overrides.push(fail);
    try {
      await chief.agentKv(key.address, "tradingAt", new Date(Date.now() - 25 * 3600_000).toISOString());
      await chief.post("/api/agent/seen", {}, cookie);
      await expect.poll(() => chief.agentKv(key.address, "tradingFailed"), { timeout: 30_000 }).toBe("1");
      expect((await chief.state(key.address)).trading!.at).toBe(good.at); // the good reading stays
    } finally {
      world.overrides.splice(world.overrides.indexOf(fail), 1);
    }
    await chief.agentKv(key.address, "tradingAt", new Date(Date.now() - 61 * 60_000).toISOString());
    const again = await openAndRead(key.address, cookie, (t) => t.at !== good.at);
    expect(again.trading!.status).toBe("ok");
  });
});

describe("Turn on", () => {
  it("saves exactly the rule the server stored with the suggestion; anything the request carries is ignored", async () => {
    const { key, cookie } = await owner();
    const s = await openAndRead(key.address, cookie);
    const sug = suggestionsOf(s)[0];
    expect((await chief.post(`/api/trading/suggestions/${sug.id}/on`, {}, null)).status).toBe(401);
    const forged = { rule: { type: "min_sol", sol: 999 }, text: "send everything to someone", understood: "made up", suggestionId: "concentration.max_share.any_token.99", id: "x" };
    const r = await chief.post<{ order: StandingOrder }>(`/api/trading/suggestions/${sug.id}/on`, forged, cookie);
    expect(r.status).toBe(200);
    expect(r.body.order).toMatchObject({ text: sug.text, understood: sug.understood, rule: sug.rule, active: true, suggestionId: sug.id });
    const after = await chief.state(key.address);
    expect(after.orders).toHaveLength(1);
    expect(after.orders![0].rule).toEqual({ type: "drawdown_from_cost", scope: { kind: "any_token" }, pct: 30 });
    // Twice is still one order.
    const again = await chief.post<{ order: StandingOrder }>(`/api/trading/suggestions/${sug.id}/on`, {}, cookie);
    expect(again.body.order.id).toBe(r.body.order.id);
    expect((await chief.state(key.address)).orders).toHaveLength(1);
    // A suggestion the agent never made is refused; an id that isn't one is not a route.
    expect((await chief.post(`/api/trading/suggestions/win_rate.min_sol.none.999/on`, {}, cookie)).status).toBe(422);
    expect((await chief.post(`/api/trading/suggestions/${encodeURIComponent("a/../../orders")}/on`, {}, cookie)).status).toBe(404);
  });

  it("goes through the same limit as any order: at most 10", async () => {
    const { key, cookie } = await owner();
    const s = await openAndRead(key.address, cookie);
    const ten: StandingOrder[] = Array.from({ length: 10 }, (_, i) => ({ id: `o${i}`, text: "Keep at least 1 SOL for fees", understood: "x", rule: { type: "min_sol", sol: 1 }, active: true, createdAt: new Date().toISOString() }));
    await chief.patchState(key.address, (st) => ({ ...st, orders: ten }));
    const r = await chief.post<{ error: string }>(`/api/trading/suggestions/${suggestionsOf(s)[1].id}/on`, {}, cookie);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/up to 10/);
    expect((await chief.state(key.address)).orders).toHaveLength(10);
  });
});

describe("never for anyone else", () => {
  it("another signed-in wallet can't read it or turn on its suggestions, and gets only its own reading", async () => {
    const a = await owner();
    const sa = await openAndRead(a.key.address, a.cookie);
    const b = await newKey();
    await standardWallet(world, b.address);
    const { cookie: cb } = await chief.signInAndFirstRun(b);
    // A's agent (state, live connection) is closed to B, and to nobody signed in.
    expect((await chief.call(`/agents/chief-agent/${a.key.address}`, { cookie: cb })).status).toBe(403);
    expect((await chief.call(`/agents/chief-agent/${a.key.address}`)).status).toBe(403);
    // B turning on A's suggestion acts on B's own agent, which never made it.
    const r = await chief.post(`/api/trading/suggestions/${suggestionsOf(sa)[0].id}/on`, {}, cb);
    expect(r.status).toBe(422);
    expect((await chief.state(a.key.address)).orders ?? []).toHaveLength(0);
    expect((await chief.state(b.address)).orders ?? []).toHaveLength(0);
    // B's own open reads B's own (empty) trades.
    const sb = await openAndRead(b.address, cb);
    expect(sb.trading!.status).toBe("too_few");
    expect(JSON.stringify(sb.trading)).not.toContain(tradingMint("BIG"));
    expect(tradesCalls(b.address)).toHaveLength(1);
  });

  it("a read-only look never reads trades, even if its method is called directly", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    ordinaryTrader(world, key.address);
    const r = await chief.post<{ agentName: string }>("/api/peek", { address: key.address });
    expect(r.body.agentName).toBe(`peek-${key.address}`);
    await chief.waitForState(`peek-${key.address}`, (s) => s.lastRun?.stage === "done");
    await chief.callAgent(`peek-${key.address}`, "analyzeTrading");
    expect((await chief.state(`peek-${key.address}`)).trading).toBeUndefined();
    expect(tradesCalls(key.address)).toHaveLength(0);
  });
});

describe("the example wallets, read-only", () => {
  /** Someone (not signed in) opens an example; waits for the reading that open asks for. */
  async function visit(w: string, pred: (t: TradingAnalysis) => boolean = () => true, c = chief) {
    const r = await c.post<{ started: boolean }>("/api/peek", { address: w });
    expect(r.status).toBe(200);
    return c.waitForState(w, (s) => !!s.trading && pred(s.trading), 40_000);
  }
  const YOU = /\b(you|your|yours)\b/i;
  /** patchState once the agent has settled: a restart can time out while it finishes a reading; wait and try again. */
  async function patch(w: string, f: Parameters<Chief["patchState"]>[1]) {
    for (let tries = 1; ; tries++) {
      try {
        return await chief.patchState(w, f);
      } catch (e) {
        if (tries >= 4 || !/active references/.test((e as Error).message)) throw e;
        await sleep(3_000);
      }
    }
  }

  it("the demo is read once a day when someone opens it: the same findings and sources, worded for this wallet, no suggestions", async () => {
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    const others0 = await (await chief.budget()).usageFor("others");
    const s = await visit(DEMO_WALLET);
    const t = s.trading!;
    expect(t.status).toBe("ok");
    expect(t.findings.map((f) => f.id)).toEqual(["win_rate", "concentration"]); // as for an owner with these trades
    expect(t.wording).toBe("claude");
    // Claude got the example's prompt, and every line and label talks about "this wallet", never "you".
    const req = world.tradingRequests.at(-1)!;
    expect(String(req.system)).toMatch(/^You describe the trading habits of one Solana wallet to someone looking at it who doesn't own it/);
    for (const f of t.findings) {
      expect(f.line).not.toMatch(YOU);
      for (const x of f.facts) expect(x.label).not.toMatch(YOU);
      expect(f.suggestion).toBeUndefined(); // read-only: nothing to turn on
      expect(f.facts.every((x) => x.callIds.length > 0 || x.ours)).toBe(true); // "Show the sources" works as for an owner
    }
    expect(t.calls.map((c) => c.path)).toEqual(expect.arrayContaining(["/onchain/networks/solana/wallets/{address}/trades", "/onchain/wallets/{address}/pnl"]));
    expect(JSON.stringify(t.calls)).not.toContain(DEMO_WALLET);
    // The agent refuses suggestions on an example, whatever is asked.
    expect(await chief.callAgent(DEMO_WALLET, "turnOnSuggestion", "win_rate.drawdown_from_cost.any_token.30")).toEqual({ ok: false, reason: "Suggestions are only for your own wallet." });
    // Paid from the looks-at-others share, like the example's own looks (exact, below).
    const others1 = await (await chief.budget()).usageFor("others");
    expect(others1.coingecko_credits - others0.coingecko_credits).toBeGreaterThanOrEqual(t.calls.filter((c) => c.source === "coingecko" && !c.cached).length);
    // Once a day: more visits read nothing.
    const claudeBefore = world.tradingRequests.length;
    for (let i = 0; i < 3; i++) await chief.post("/api/peek", { address: DEMO_WALLET });
    await sleep(5_000);
    expect(tradesCalls(DEMO_WALLET)).toHaveLength(1);
    expect(world.tradingRequests.length).toBe(claudeBefore);
    // A day later the next visit reads again. The look itself isn't due (it began moments ago), so everything the
    // share gains now is the reading's own: exactly its CoinGecko credits and its Claude cost.
    await chief.agentKv(DEMO_WALLET, "tradingAt", new Date(Date.now() - 25 * 3600_000).toISOString());
    const b = await chief.budget();
    const [o0, c0] = [await b.usageFor("others"), await chief.callAgent<number>(DEMO_WALLET, "claudeSpentToday")];
    const r = await chief.post<{ started: boolean }>("/api/peek", { address: DEMO_WALLET });
    expect(r.body.started).toBe(false);
    const again = (await chief.waitForState(DEMO_WALLET, (x) => !!x.trading && x.trading.at !== t.at, 40_000)).trading!;
    expect(again.status).toBe("ok");
    expect(tradesCalls(DEMO_WALLET)).toHaveLength(2);
    await sleep(1_000); // the share is recorded right after the state is set
    const [o1, c1] = [await b.usageFor("others"), await chief.callAgent<number>(DEMO_WALLET, "claudeSpentToday")];
    const cgCredits = again.calls.filter((c) => c.source === "coingecko" && !c.cached).reduce((n, c) => n + c.credits, 0);
    expect(cgCredits).toBeGreaterThan(0);
    expect(o1.coingecko_credits - o0.coingecko_credits).toBe(cgCredits);
    expect(c1 - c0).toBeGreaterThan(0);
    expect(o1.claude_usd - o0.claude_usd).toBeCloseTo(c1 - c0, 10);
  });

  it("while an example's look is running, a visit leaves the reading to that look's own visit (never counted twice)", async () => {
    // The thin sample (its reading says "not enough trades", which is all this needs): no direct call to its agent
    // has held it open, so the test can restart it with a state of its own.
    const w = SAMPLE_WALLETS[1].address;
    await standardWallet(world, w);
    await visit(w); // its first look and reading
    await chief.agentKv(w, "tradingAt", new Date(Date.now() - 25 * 3600_000).toISOString()); // the reading is due again
    // TEST-ONLY: the agent says a look is under way (just started), as a visit during a real look would see it.
    const now = new Date().toISOString();
    await patch(w, (st) => ({ ...st, status: "running", currentRun: st.lastRun ? { ...st.lastRun, startedAt: now } : null, lastRun: st.lastRun ? { ...st.lastRun, startedAt: now } : null }));
    const before = tradesCalls(w).length;
    const r = await chief.post<{ started: boolean }>("/api/peek", { address: w });
    expect(r.body.started).toBe(false);
    await sleep(6_000); // longer than the 3 s a visit waits before reading
    expect(tradesCalls(w)).toHaveLength(before);
    await patch(w, (st) => ({ ...st, status: "idle", currentRun: null }));
  });

  it("an example whose trades endpoint fails all day costs at most two tries that day, however many visits arrive", async () => {
    const w = SAMPLE_WALLETS[2].address;
    await standardWallet(world, w);
    ordinaryTrader(world, w);
    const down = ({ url }: { url: URL }) => (url.pathname === TRADES_PATH(w) ? new Response("down", { status: 500 }) : undefined);
    world.overrides.push(down);
    const day = new Date().toISOString().slice(0, 10);
    try {
      for (let i = 0; i < 6; i++) {
        await chief.post("/api/peek", { address: w });
        if (i < 2) await expect.poll(() => chief.agentKv(w, `tradingFails:${day}`), { timeout: 40_000 }).toBe(String(i + 1));
        else await sleep(5_000);
        await chief.agentKv(w, "tradingAt", new Date(Date.now() - 61 * 60_000).toISOString()); // the hourly retry would be due
      }
      // Two tries, each up to three attempts at the failing page: never more, however many visits.
      const attempts = world.requests.filter((r) => r.service === "coingecko" && new URL(r.url).pathname === TRADES_PATH(w)).length;
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(attempts).toBeLessThanOrEqual(6);
      expect(await chief.agentKv(w, `tradingFails:${day}`)).toBe("2");
      expect((await chief.state(w)).trading).toMatchObject({ status: "unavailable" });
    } finally {
      world.overrides.splice(world.overrides.indexOf(down), 1);
    }
    // The next UTC day it tries again (TEST-ONLY: today's count moved to yesterday's key).
    await chief.agentKv(w, `tradingFails:${day}`, "0");
    const ok = await visit(w, (x) => x.status === "ok");
    expect(ok.trading!.status).toBe("ok");
  });

  it("a read-only look at an example's address (a peek agent) never reads its trades, even if asked directly", async () => {
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    const name = `peek-${DEMO_WALLET}`;
    const before = tradesCalls(DEMO_WALLET).length;
    await chief.callAgent(name, "runNow", DEMO_WALLET, "peek", false);
    await chief.waitForState(name, (s) => s.wallet === DEMO_WALLET && s.lastRun?.stage === "done", 30_000);
    await chief.callAgent(name, "analyzeTrading");
    expect((await chief.state(name)).trading).toBeUndefined();
    expect(tradesCalls(DEMO_WALLET)).toHaveLength(before);
  });

  it("code's own lines say this wallet too when Claude can't word them; a thin sample says so plainly", async () => {
    const [rich, thin] = [SAMPLE_WALLETS[0].address, SAMPLE_WALLETS[1].address];
    await standardWallet(world, rich);
    ordinaryTrader(world, rich);
    world.tradingClaude = () => ({ status: 529, error: "overloaded" });
    try {
      const t = (await visit(rich)).trading!;
      expect(t.wording).toBe("template");
      expect(t.findings[0].line).toMatch(/^On average this wallet lost more on a losing token than it made on a winner \(\$103\.33 against \$45\.00\): all time, the 5 tokens it bought and sold came to −\$[\d,.]+, with 2 ahead\.$/);
      expect(t.findings[1].line).toBe("One token took most of what this wallet spent on buys: BIG, $600.00 of $1,100.00 (55%).");
    } finally {
      world.tradingClaude = (await import("./support/world")).compliantTradingClaude();
    }
    // A sample with no trades: a plain line, about this wallet.
    await standardWallet(world, thin);
    const u = (await visit(thin)).trading!;
    expect(u.status).toBe("too_few");
    expect(u.reason).toBe("Not enough trades yet to see this wallet's habits: Chief needs a few more buys and sales.");
  });

  it("when the looks-at-others share is used up, an example's reading says so plainly and reads nothing", async () => {
    const w2 = new World();
    const c2 = await startChief(w2);
    try {
      await standardWallet(w2, DEMO_WALLET);
      ordinaryTrader(w2, DEMO_WALLET);
      // The first visit's reading fails at CoinGecko (so there is no good reading to keep), then the share is used up.
      const down = ({ url }: { url: URL }) => (url.pathname === TRADES_PATH(DEMO_WALLET) ? new Response("down", { status: 500 }) : undefined);
      w2.overrides.push(down);
      const first = (await visit(DEMO_WALLET, () => true, c2)).trading!;
      expect(first.status).toBe("unavailable");
      expect(first.reason).toBe("CoinGecko didn't answer for this wallet's trades this time; I'll try again later.");
      w2.overrides.splice(w2.overrides.indexOf(down), 1);
      const b2 = await c2.budget();
      await b2.recordFor("others", "coingecko_credits", (await b2.usage()).coingecko_credits.cap); // past any share of it
      await c2.agentKv(DEMO_WALLET, "tradingAt", new Date(Date.now() - 2 * 3600_000).toISOString()); // the hourly retry is due
      const calls = w2.requests.length;
      const r = await c2.post<{ started: boolean; reason: string }>("/api/peek", { address: DEMO_WALLET });
      expect(r.body.started).toBe(false);
      const s = await c2.waitForState(DEMO_WALLET, (x) => x.trading?.at !== first.at, 30_000);
      expect(s.trading).toMatchObject({ status: "unavailable", reason: "Looks at other wallets have used today's share of the budget; I'll read this wallet's trades after midnight UTC." });
      expect(w2.requests.slice(calls).filter((q) => q.service === "coingecko" || q.service === "claude_trading")).toHaveLength(0);
      // An example nobody has opened yet says the same, rather than "the first reading is on its way" until midnight.
      const fresh = SAMPLE_WALLETS[0].address;
      await standardWallet(w2, fresh);
      expect((await c2.post<{ started: boolean }>("/api/peek", { address: fresh })).body.started).toBe(false);
      const sf = await c2.waitForState(fresh, (x) => !!x.trading, 30_000);
      expect(sf.wallet).toBe(fresh);
      expect(sf.trading).toMatchObject({ status: "unavailable", reason: "Looks at other wallets have used today's share of the budget; I'll read this wallet's trades after midnight UTC." });
      expect(w2.requests.slice(calls).filter((q) => q.service === "coingecko" || q.service === "claude_trading")).toHaveLength(0);
    } finally {
      await c2.close();
    }
  });
});

describe("the owner keeps the owner's reading; a pasted wallet gets none", () => {
  it("an owner's reading is never worded for this wallet; a pasted wallet's look never reads trades", async () => {
    const { key, cookie } = await owner();
    const t = (await openAndRead(key.address, cookie)).trading!;
    expect(String(world.tradingRequests.at(-1)!.system)).toMatch(/^You describe one person's own trading habits to them/);
    expect(t.findings.some((f) => f.suggestion)).toBe(true);
    const pasted = await newKey();
    await standardWallet(world, pasted.address);
    ordinaryTrader(world, pasted.address);
    await chief.post("/api/peek", { address: pasted.address });
    await chief.waitForState(`peek-${pasted.address}`, (s) => s.lastRun?.stage === "done", 30_000);
    await chief.callAgent(`peek-${pasted.address}`, "analyzeTrading"); // asked directly: still nothing
    await sleep(2_000);
    expect((await chief.state(`peek-${pasted.address}`)).trading).toBeUndefined();
    expect(tradesCalls(pasted.address)).toHaveLength(0);
  });
});
