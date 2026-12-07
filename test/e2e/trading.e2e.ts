// "Your trading", end to end: the owner's agent reads their trades once a day when they open their page, never for a
// read-only look, a public wallet or anyone else; "Turn on" saves exactly the rule the server stored with its
// suggestion, whatever the request carries; Claude failing leaves the template wording.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChiefState, StandingOrder, TradingAnalysis } from "../../src/core/types";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { botTrader, ordinaryTrader, tradingMint } from "./support/trading";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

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

  it("Claude failing leaves the template wording, with the same numbers", async () => {
    const { key, cookie } = await owner();
    world.tradingClaude = () => ({ status: 529, error: "overloaded" });
    try {
      const t = (await openAndRead(key.address, cookie)).trading!;
      expect(t.status).toBe("ok");
      expect(t.wording).toBe("template");
      expect(t.findings[0].line).toMatch(/^All time, you came out ahead on 2 of 5 tokens you sold \(40%\); your average win was \$45\.00 and your average loss \$103\.33\./);
      expect(t.findings[1].line).toBe("BIG took 55% of what you spent on buys ($600.00 of $1,100.00).");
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
    expect(t.reason).toMatch(/^This wallet trades like a bot \(about \d+ transactions a day\)/);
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

  it("the public demo and sample wallets never read trades, even before anyone visited them publicly", async () => {
    for (const w of [DEMO_WALLET, SAMPLE_WALLETS[0].address]) {
      await standardWallet(world, w);
      ordinaryTrader(world, w);
      await chief.post("/api/peek", { address: w });
      await chief.waitForState(w, (s) => s.lastRun?.stage === "done", 30_000);
      await chief.callAgent(w, "analyzeTrading");
      // TEST-ONLY: forget that it was visited publicly; its address alone still keeps it out.
      await chief.agentKv(w, "public", "0");
      await chief.callAgent(w, "analyzeTrading");
      expect((await chief.state(w)).trading).toBeUndefined();
      expect(await chief.callAgent(w, "turnOnSuggestion", "win_rate.drawdown_from_cost.any_token.30")).toMatchObject({ ok: false });
      expect(tradesCalls(w)).toHaveLength(0);
    }
  });
});
