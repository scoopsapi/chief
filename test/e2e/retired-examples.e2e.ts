// The example wallets shown until Dec 12 (RETIRED_EXAMPLES): once the page no longer lists one, its public agent stops
// checking on its own (no look, no repeating check, nothing re-arms one) unless its real owner signs in and opens it.
// While one is still listed, nothing changes; an ordinary wallet's agent is never touched.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECK_INTERVAL_S } from "../../src/worker/schedule";
import { isListedExample, RETIRED_EXAMPLES } from "../../src/worker/retired";
import { addr } from "../support/wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { World } from "./support/world";

type Row = { id: string; callback: string; type: string; intervalSeconds?: number };
const world = new World();
let chief: Chief;
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const call = <T>(name: string, method: string, ...args: unknown[]) => chief.callAgent<T>(name, method, ...args);
const ticks = async (name: string) => (await call<Row[]>(name, "listSchedules", {})).filter((s) => s.type === "interval" && s.callback === "tick");
const runsOf = async (name: string) => {
  const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "ChiefAgent", { name });
  return (await st.exec<{ id: string }>("SELECT id FROM runs")).length;
};

/** An example's public agent as an earlier version left it: its wallet, "public", and a repeating 4-hour check. */
async function asOldExample(address: string) {
  world.setWallet(address, [{ label: "tok", mint: addr(`mint:retired-${address}`), amount: 1_000_000_000n, decimals: 6 }]);
  world.addMarket({ mint: addr(`mint:retired-${address}`), symbol: "TOK", priceUsd: 0.5, reserveUsd: 800_000, change24hPct: 2 });
  await call(address, "visitPublicTrading", address); // sets its wallet and "public" (no look)
  await call(address, "scheduleEvery", CHECK_INTERVAL_S, "tick");
  expect((await ticks(address)).map((t) => t.intervalSeconds)).toEqual([CHECK_INTERVAL_S]);
}

const unlisted = [...RETIRED_EXAMPLES].filter((a) => !isListedExample(a));
const listed = [...RETIRED_EXAMPLES].filter((a) => isListedExample(a));

describe("retired example wallets", { timeout: 120_000 }, () => {
  it("the four addresses", () => {
    expect(RETIRED_EXAMPLES.size).toBe(4);
  });

  // Runs once the page lists other examples (the page branch); today all four are still listed.
  it.skipIf(!unlisted.length)("no longer listed and never opened by its owner: a tick, a wake, a public visit and a sharp move do nothing; its owner's visit brings it back", async () => {
    const x = unlisted[0];
    await asOldExample(x);
    await call(x, "tick");
    expect(await ticks(x)).toEqual([]);
    expect(await runsOf(x)).toBe(0);
    expect((await chief.state(x)).nextRunAt).toBeNull();
    expect(await call<{ started: boolean }>(x, "visitPublic", x)).toMatchObject({ started: false });
    await call(x, "startHourly");
    await call(x, "onMove", { mint: addr(`mint:retired-${x}`), symbol: "TOK", changePct: 20, windowMinutes: 15, fromUsd: 0.4, toUsd: 0.5, at: new Date().toISOString() });
    expect(await ticks(x)).toEqual([]);
    expect(await runsOf(x)).toBe(0);
    // Its real owner signed in once (the same record sign-in, the owner's page load and their Run now write): an
    // ordinary agent again.
    await chief.agentKv(x, "ownerVisitAt", String(Date.now()));
    await call(x, "scheduleEvery", CHECK_INTERVAL_S, "tick");
    await call(x, "tick");
    expect((await ticks(x)).map((t) => t.intervalSeconds)).toEqual([CHECK_INTERVAL_S]);
    expect(await runsOf(x)).toBe(1);
  });

  it.skipIf(!listed.length)("still listed: an example's agent checks as before", async () => {
    const x = listed[0];
    await asOldExample(x);
    await call(x, "tick");
    expect((await ticks(x)).map((t) => t.intervalSeconds)).toEqual([CHECK_INTERVAL_S]);
    expect(await runsOf(x)).toBe(1);
  });

  it("an ordinary wallet's agent is untouched: its check stays and a tick looks", async () => {
    const key = await newKey();
    world.setWallet(key.address, [{ label: "tok", mint: addr(`mint:ordinary-${key.address}`), amount: 1_000_000_000n, decimals: 6 }]);
    world.addMarket({ mint: addr(`mint:ordinary-${key.address}`), symbol: "TOK", priceUsd: 0.5, reserveUsd: 800_000, change24hPct: 2 });
    await chief.signInAndFirstRun(key);
    const before = await runsOf(key.address);
    await call(key.address, "tick");
    expect((await ticks(key.address)).map((t) => t.intervalSeconds)).toEqual([CHECK_INTERVAL_S]);
    expect(await runsOf(key.address)).toBe(before + 1);
  });
});
