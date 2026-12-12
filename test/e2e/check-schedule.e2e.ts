// The regular check is one schedule, every 4 hours, through the real Worker and the real Agents SDK (agents 0.34.1).
// Seen live on Dec 12: the example wallets were checked at 8:26, 9:26, 10:26, 11:26 PM and 12:26 AM, while the page and
// CHECK_INTERVAL_S say every 4 hours. The cause: commit 5a2d675 (Dec 5) moved the interval from 1 hour to 4, and the
// SDK's scheduleEvery is idempotent only for the same interval, so every agent that already had its hourly "tick" kept
// it (alone, or beside a new 4-hour one). Nothing cancelled it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECK_INTERVAL_S } from "../../src/worker/schedule";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

type Row = { id: string; callback: string; type: string; time: number; intervalSeconds?: number; delayInSeconds?: number };

const world = new World();
let chief: Chief;
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

/** One of the agent's own methods (the SDK's scheduling API included), through the Durable Object binding. */
const call = <T>(name: string, method: string, ...args: unknown[]) => chief.callAgent<T>(name, method, ...args);
const ticksOf = (rows: Row[]) => rows.filter((s) => s.type === "interval" && s.callback === "tick");
const ticks = async (name: string) => ticksOf(await call<Row[]>(name, "listSchedules", {}));
const nowS = () => Date.now() / 1000;

/** The SDK's own job rows, read straight from the agent's storage (no handle to the object, so it can still restart). */
type JobRow = { id: string; fn: string; time: number; payload: string };
async function jobs(name: string): Promise<JobRow[]> {
  const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "ChiefAgent", { name });
  return st.exec<JobRow>("SELECT id, fn, time, payload FROM cf_agents_jobs ORDER BY id");
}
const interval = (j: JobRow) => (JSON.parse(j.payload) as { type?: string; intervalSeconds?: number }).intervalSeconds;
const tickJobs = async (name: string) => (await jobs(name)).filter((j) => j.fn === "tick" && (JSON.parse(j.payload) as { type?: string }).type === "interval");

describe("the regular check: exactly one schedule, every 4 hours", { timeout: 120_000 }, () => {
  it("the SDK keeps an hourly row beside the 4-hour one; armChecks leaves only the 4-hour one and keeps one-off schedules", async () => {
    expect(CHECK_INTERVAL_S).toBe(4 * 3600);
    const key = await newKey();
    await standardWallet(world, key.address);
    await chief.signInAndFirstRun(key);
    const name = key.address;
    const [four] = await ticks(name);
    expect((await ticks(name)).map((t) => t.intervalSeconds)).toEqual([CHECK_INTERVAL_S]);

    // An agent from before Dec 5 had scheduleEvery(3600, "tick"). The SDK keeps both: a different interval is a new
    // row, and the same one again is not (idempotent).
    const hourly = await call<Row>(name, "scheduleEvery", 3600, "tick");
    await call<Row>(name, "scheduleEvery", CHECK_INTERVAL_S, "tick");
    const both = await ticks(name);
    expect(both.map((t) => t.intervalSeconds).sort((a, b) => a! - b!)).toEqual([3600, CHECK_INTERVAL_S]);
    // The hourly row's next run is an hour away: it ticks hourly, beside the 4-hour row.
    expect(hourly.time - nowS()).toBeGreaterThan(3600 - 60);
    expect(hourly.time - nowS()).toBeLessThanOrEqual(3600 + 1);
    // One-off schedules, on the same callback and another one: never touched.
    const oneOff = await call<Row>(name, "schedule", 600, "tick");
    const refresh = await call<Row>(name, "schedule", 900, "refreshAfterTrade");

    // What every wake runs (onStart -> tidyChecks -> armChecks): exactly one repeating tick, the existing 4-hour row.
    await call(name, "tidyChecks");
    const after = await call<Row[]>(name, "listSchedules", {});
    expect(ticksOf(after).map((t) => [t.id, t.intervalSeconds])).toEqual([[four.id, CHECK_INTERVAL_S]]);
    expect(after.map((s) => s.id)).toEqual(expect.arrayContaining([oneOff.id, refresh.id]));
    // "Next check" says when that row runs.
    expect(Date.parse((await chief.state(name)).nextRunAt!)).toBe(ticksOf(after)[0].time * 1000);
    // Safe to run again: nothing changes.
    await call(name, "tidyChecks");
    expect((await ticks(name)).map((t) => [t.id, t.intervalSeconds])).toEqual([[four.id, CHECK_INTERVAL_S]]);
  });

  it("on a real wake: an agent left with only its hourly row gets one 4-hour row, never none; a second wake changes nothing", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const name = key.address;
    // The owner opening the page: a request through the Worker, which wakes the object (no handle held here).
    const wake = () => chief.post("/api/agent/seen", {}, cookie);
    // Make it an agent from before Dec 5 whose schedule was never re-armed: its tick row, but hourly (the SDK's own row,
    // with the interval it had then). Written in storage, so no handle keeps the object from restarting.
    const [row] = await tickJobs(name);
    const payload = { ...JSON.parse(row.payload), intervalSeconds: 3600 };
    const st = await chief.mf.unsafeGetDurableObjectStorage("chief", "ChiefAgent", { name });
    await st.exec("UPDATE cf_agents_jobs SET payload = ?, time = ? WHERE id = ?", JSON.stringify(payload), Date.now() + 3600_000, row.id);
    expect((await tickJobs(name)).map(interval)).toEqual([3600]);
    // Restart the object; the next request is a fresh wake (onStart).
    await chief.patchState(name, (s) => s);
    expect((await wake()).status).toBe(200);
    const deadline = Date.now() + 10_000;
    let left = await tickJobs(name);
    while ((left.length !== 1 || interval(left[0]) !== CHECK_INTERVAL_S) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      left = await tickJobs(name);
    }
    expect(left.map(interval)).toEqual([CHECK_INTERVAL_S]);
    // A new row: its first run is 4 hours from the wake, and "next check" says so.
    expect(left[0].time / 1000 - nowS()).toBeGreaterThan(CHECK_INTERVAL_S - 120);
    expect(Date.parse((await chief.state(name)).nextRunAt!)).toBe(Math.floor(left[0].time / 1000) * 1000);
    // A second wake: the same single row.
    await chief.patchState(name, (s) => s);
    expect((await wake()).status).toBe(200);
    expect((await tickJobs(name)).map((j) => [j.id, interval(j)])).toEqual([[left[0].id, CHECK_INTERVAL_S]]);
  });

  it("a read-only look at someone else's wallet has no regular check, and a wake does not give it one", async () => {
    const other = await newKey();
    await standardWallet(world, other.address);
    expect((await chief.post<{ started: boolean }>("/api/peek", { address: other.address })).body.started).toBe(true);
    const name = `peek-${other.address}`;
    await chief.waitForState(name, (s) => s.lastRun?.stage === "done", 30_000);
    await call(name, "tidyChecks");
    expect(await ticks(name)).toEqual([]);
  });
});
