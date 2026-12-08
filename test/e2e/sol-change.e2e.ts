// SOL's 24-hour change through the real Worker: it comes from CoinGecko's main market data for the coin `solana`
// (/coins/markets), never from the onchain price call's figure for wrapped SOL, which can be some pool's own (Dec 8:
// +0.47% while SOL fell about 2.9%). SOL's row, the wallet's day change, the figure a holding's why compares with, and
// the rule form's market panel for wrapped SOL all use it; when the call fails, SOL's change is unknown, never the
// onchain figure.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type MarketPanel } from "../../src/core/follow/contract";
import type { ChiefState, HoldingRow } from "../../src/core/types";
import { addr } from "../support/wallet";
import { testWrapSecret } from "./support/follow";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { World } from "./support/world";

const WSOL = "So11111111111111111111111111111111111111112";
let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world, { secrets: { FOLLOW_FAKE_CHAIN: "1", PLAN_KEY_WRAP: testWrapSecret(), PLAN_OPEN: "1" } });
});
afterAll(() => chief?.close());

const solRow = (s: ChiefState): HoldingRow => s.portfolio!.holdings.find((h) => h.native)!;
const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** 1.5 SOL ($210 at $140) and 1,000 of one token at $0.50 ($500) that moved `tokenPct` over the day. */
function wallet(owner: string, tokenPct: number) {
  const mint = addr(`mint:solchange-${owner}`);
  world.setWallet(owner, [{ label: "tok", mint, amount: 1_000_000_000n, decimals: 6 }]);
  world.addMarket({ mint, symbol: "TOK", priceUsd: 0.5, reserveUsd: 800_000, change24hPct: tokenPct });
  world.addInfo({ mint, holders: 20_000, top10Pct: 20, mintAuthority: "no" });
  return mint;
}

describe("SOL's 24-hour change on the page", () => {
  it("onchain +0.47, main market -2.9: SOL's row and the day change use -2.9, from one /coins/markets call", async () => {
    world.solPoolChange24hPct = 0.47;
    world.solChange24hPct = -2.9;
    await chief.purgeCache();
    const key = await newKey();
    wallet(key.address, 1);
    const mark = world.mark();
    const { state } = await chief.signInAndFirstRun(key);
    expect(state.lastRun!.stage).toBe("done");
    expect(solRow(state)).toMatchObject({ mint: WSOL, priceUsd: 140, valueUsd: 210, change24hPct: -2.9 });
    // Now $710; 24 h ago SOL 210 / 0.971 and the token 500 / 1.01.
    expect(state.portfolio!.change24hPct).toBe(Math.round(((710 / (210 / 0.971 + 500 / 1.01) - 1) * 100) * 100) / 100);
    const asked = world.since(mark, "coingecko").map((r) => new URL(r.url));
    expect(asked.filter((u) => u.pathname === "/api/v3/coins/markets").map((u) => u.searchParams.get("ids"))).toEqual(["solana"]);
    expect(asked.some((u) => u.pathname === "/api/v3/simple/price")).toBe(false);
    expect(state.lastRun!.calls.find((c) => c.label === "the price of SOL")).toMatchObject({ path: "/coins/markets", status: 200 });
  });

  it("a holding's why compares with SOL's main market figure: the saved basis and the sentence say -4.0%, never the onchain +0.47", async () => {
    world.solPoolChange24hPct = 0.47;
    world.solChange24hPct = -4;
    await chief.purgeCache();
    const key = await newKey();
    const mint = wallet(key.address, -5);
    const { state } = await chief.signInAndFirstRun(key);
    expect(solRow(state).change24hPct).toBe(-4);
    const w = state.whys?.[mint];
    expect(w, JSON.stringify(state.lastRun!.skipped)).toBeTruthy();
    expect(w!.basis?.sol).toBe(-4);
    expect(w!.verdict).toBe("It moved with the market: SOL itself moved −4.0% over the day, and nothing token-specific stands out.");
    // SOL's own why is decided on its own row's figure.
    const sol = state.whys?.[WSOL];
    expect(sol?.changePct).toBe(-4);
    expect(JSON.stringify(state.whys)).not.toMatch(/0\.47|\+0\.5%/);
  });

  it("the main market call fails: SOL's change is unknown (no figure, no day change), and a why never compares with the onchain figure", async () => {
    // The onchain figure for wrapped SOL (-4%) would give the token (-5%) the market answer if it were used.
    world.solPoolChange24hPct = -4;
    world.solChange24hPct = -2.9;
    await chief.purgeCache();
    const down = ({ service, url }: { service: string; url: URL }) => (service === "coingecko" && url.pathname.endsWith("/coins/markets") ? json({ status: { error_code: 500 } }, 500) : undefined);
    world.overrides.push(down);
    try {
      const key = await newKey();
      const mint = wallet(key.address, -5);
      const { state } = await chief.signInAndFirstRun(key);
      expect(state.lastRun!.stage).toBe("done");
      expect(state.lastRun!.skipped.map((s) => s.reason)).toContain("SOL price: the price of SOL: 500");
      // SOL is still valued at the onchain price (the e2e world answers $140 for it there too); its change is unknown.
      expect(solRow(state)).toMatchObject({ priceUsd: 140, valueUsd: 210, change24hPct: null });
      // No day change: the token's -5% alone would be read as the whole wallet's.
      expect(state.portfolio!.change24hPct).toBeNull();
      expect(state.whys?.[WSOL]).toBeUndefined(); // no figure, so SOL is not a mover and gets no why
      // The token is a mover and gets a why, which has no SOL figure to compare with: never the onchain -4%.
      const w = state.whys?.[mint];
      expect(w, JSON.stringify(state.lastRun!.skipped)).toBeTruthy();
      expect(w!.changePct).toBe(-5);
      expect(w!.basis).toBeTruthy();
      expect(w!.basis!.sol).toBeNull();
      expect(w!.verdict).not.toMatch(/^It moved with the market/);
      expect(JSON.stringify(w)).not.toMatch(/SOL itself moved/);
    } finally {
      world.overrides.splice(world.overrides.indexOf(down), 1);
    }
  });
});

describe("the rule form's market panel for wrapped SOL", () => {
  it("shows SOL's main market change, not the onchain figure; another token's panel still reads the onchain call", async () => {
    world.solPoolChange24hPct = 0.47;
    world.solChange24hPct = -2.94;
    world.addMarket({ mint: WSOL, symbol: "SOL", name: "Wrapped SOL", priceUsd: 140, reserveUsd: 50_000_000 });
    await chief.purgeCache();
    const key = await newKey();
    const { cookie } = await chief.signIn(key);
    expect((await chief.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
    const mark = world.mark();
    const r = await chief.call<MarketPanel>(`/api/plan/market?mint=${WSOL}`, { cookie });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ mint: WSOL, change24hPct: -2.9, saved: false });
    const paths = world.since(mark, "coingecko").map((x) => new URL(x.url).pathname);
    expect(paths).toContain("/api/v3/coins/markets");
    expect(paths.some((p) => p.includes("/token_price/"))).toBe(false); // the same number of calls: one replaced the other
    // Another token's panel: its change from the onchain call, as before.
    const other = addr("mint:solchange-panel-other");
    world.addMarket({ mint: other, symbol: "OTH", priceUsd: 2, reserveUsd: 900_000, change24hPct: 6.04 });
    const o = await chief.call<MarketPanel>(`/api/plan/market?mint=${other}`, { cookie });
    expect(o.body).toMatchObject({ mint: other, change24hPct: 6 });
  });

  it("with the main market call failing, wrapped SOL's panel shows no 24-hour change rather than the onchain one", async () => {
    world.solPoolChange24hPct = 0.47;
    const down = ({ service, url }: { service: string; url: URL }) => (service === "coingecko" && url.pathname.endsWith("/coins/markets") ? json({ error: "bad request" }, 400) : undefined);
    world.overrides.push(down);
    try {
      await chief.purgeCache();
      const key = await newKey();
      const { cookie } = await chief.signIn(key);
      expect((await chief.post("/api/plan/accept", { version: PLAN_ACCEPT_VERSION, typed: PLAN_ACCEPT_PHRASE }, cookie)).status).toBe(200);
      const r = await chief.call<MarketPanel>(`/api/plan/market?mint=${WSOL}`, { cookie });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ mint: WSOL, change24hPct: null, saved: false });
    } finally {
      world.overrides.splice(world.overrides.indexOf(down), 1);
    }
  });
});
