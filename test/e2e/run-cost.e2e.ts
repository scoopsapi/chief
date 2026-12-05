// MEASUREMENT, not a rule: what one of Chief's automatic hourly runs costs for a typical wallet, and how many active
// wallets the daily caps carry at that rate. It changes nothing; the hourly schedule is the owner's decision. The figures
// are each run's own record (RunSummary.credits and costUsd, what the agent writes to the budget), from the fake world's
// recorded CoinGecko and Helius answers. Claude's dollars come from the fake's fixed answer size (2,100 tokens in, 380
// out), so they are rough. Run alone with:  npx vitest run --config vitest.e2e.config.ts test/e2e/run-cost.e2e.ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OTHERS_SHARE } from "../../src/worker/limits";
import type { RunSummary } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { addr } from "../support/wallet";
import { World } from "./support/world";
import { standardWallet } from "./support/wallets";

type Cost = { cg: number; helius: number; claude: number; calls: number };
const costOf = (r: RunSummary): Cost => ({ cg: r.credits.coingecko, helius: r.credits.helius, claude: r.costUsd, calls: r.calls.length });

/** A wallet of `n` priced tokens (plus SOL), $20 to $200 each, each with its own pool; `movers` of them moved 25% today. */
function holdings(world: World, owner: string, n: number, movers: number) {
  const specs = Array.from({ length: n }, (_, i) => ({ label: `cost${i}`, mint: addr(`mint:cost-${owner}-${i}`), amount: 1_000_000_000n, decimals: 6 }));
  world.setWallet(owner, specs);
  specs.forEach((s, i) => {
    const pool = addr(`pool:cost-${owner}-${i}`);
    world.addMarket({ mint: s.mint, symbol: `C${i}`, priceUsd: 0.02 + i * 0.02, reserveUsd: 500_000, topPool: pool, change24hPct: i < movers ? 25 : 1 });
    world.addPool({ pool, reserveUsd: 500_000 });
  });
}

describe("what one automatic hourly run costs (measurement)", { timeout: 240_000 }, () => {
  let chief: Chief;
  const world = new World();
  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(() => chief?.close());

  /**
   * For one wallet: its first run (sign-in), then a "busy" hourly run (the shared cache expired, something changed so
   * Claude decides again, and the movers' Why? looks are due again), then a "quiet" one (cache expired, nothing changed).
   */
  async function measure(setup: (owner: string) => Promise<unknown> | void) {
    const key = await newKey();
    await setup(key.address);
    const { state } = await chief.signInAndFirstRun(key);
    const first = costOf(state.lastRun!);
    // Busy: whys out of date and the decision fingerprint changed. (State is rewritten before any tick: a handle to the
    // agent would stop the harness from restarting it.)
    await chief.patchState(key.address, (s) => ({ ...s, whys: {} }));
    await chief.agentKv(key.address, "decideFingerprint", "changed");
    await chief.purgeCache();
    const busy = costOf((await chief.tick(key.address)).lastRun!);
    await chief.purgeCache();
    const quiet = costOf((await chief.tick(key.address)).lastRun!);
    return { first, busy, quiet };
  }

  it("for a wallet of about 10 holdings and of 1 holding, and the wallets the daily caps carry", async () => {
    const ten = await measure((o) => holdings(world, o, 10, 2));
    const one = await measure((o) => holdings(world, o, 1, 0));
    // The suite's standard wallet: 9 accounts with something for each card, so Claude decides on every changed hour.
    const cards = await measure((o) => standardWallet(world, o));
    expect(cards.busy.claude).toBeGreaterThan(0);
    for (const m of [ten, one, cards]) {
      expect(m.quiet.cg + m.quiet.helius).toBeGreaterThan(0);
      expect(m.quiet.claude).toBe(0); // nothing changed: Claude is not asked
    }
    // What hourly runs may use a day: each cap, less the price watcher's reserve (CoinGecko), less the looks-at-others
    // share, less the watcher's one batched price read a minute (CoinGecko, 1,440 a day, before any live stream).
    // The Worker's own caps, as everyone but the price watcher sees them (CoinGecko's already less its reserve).
    const caps = await (await chief.budget()).usage();
    const room = { cg: caps.coingecko_credits.cap * (1 - OTHERS_SHARE) - 1440, helius: caps.helius_credits.cap * (1 - OTHERS_SHARE), claude: caps.claude_usd.cap * (1 - OTHERS_SHARE) };
    const carry = (c: Cost) => ({
      cg: c.cg ? Math.floor(room.cg / (24 * c.cg)) : Infinity,
      helius: c.helius ? Math.floor(room.helius / (24 * c.helius)) : Infinity,
      claude: c.claude ? Math.floor(room.claude / (24 * c.claude)) : Infinity,
    });
    const rows = [
      ["10 holdings, first run (sign-in)", ten.first],
      ["10 holdings, busy hour (cache cold, decide, 2 movers' Why?)", ten.busy],
      ["10 holdings, quiet hour (cache cold, nothing changed)", ten.quiet],
      ["1 holding, first run (sign-in)", one.first],
      ["1 holding, busy hour", one.busy],
      ["1 holding, quiet hour", one.quiet],
      ["wallet with cards (9 accounts), first run", cards.first],
      ["wallet with cards, busy hour (Claude decides again)", cards.busy],
      ["wallet with cards, quiet hour", cards.quiet],
    ] as const;
    const lines = [
      `caps: CoinGecko ${caps.coingecko_credits.cap} (after the price-watch reserve), Helius ${caps.helius_credits.cap}, Claude $${caps.claude_usd.cap}; room a day for hourly runs: CoinGecko ${room.cg}, Helius ${room.helius}, Claude $${room.claude.toFixed(2)}`,
      "| run | calls | CoinGecko | Helius | Claude $ | wallets at 24 a day: by CoinGecko / Helius / Claude |",
      "|---|---|---|---|---|---|",
      ...rows.map(([name, c]) => {
        const k = carry(c);
        return `| ${name} | ${c.calls} | ${c.cg} | ${c.helius} | ${c.claude.toFixed(4)} | ${k.cg} / ${k.helius} / ${k.claude} |`;
      }),
    ];
    console.log(`\nRUN COST\n${lines.join("\n")}\n`);
  });
});
