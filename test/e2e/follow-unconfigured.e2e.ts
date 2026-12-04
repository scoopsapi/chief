// The Worker with the Danger Zone allowlisted but no on-chain part configured (FOLLOW_GUARD_PROGRAM unset, and not the
// tests' stand-in): the owner can read the page's state and accept, but setup says plainly why nothing can happen, and
// nothing reaches Solana. With FOLLOW_GUARD_PROGRAM set, setup goes to the real Squads part (which, in this fake world
// with no Squads program on it, finds no program config and fails without sending anything).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION } from "../../src/core/follow/contract";
import { NO_CHAIN } from "../../src/core/follow/desk";
import { newChiefKey } from "./support/follow";
import { startChief, type Chief } from "./support/harness";
import { newKey, type TestKey } from "./support/keys";
import { World } from "./support/world";

const GUARD = "GuardXq9wTzE1u3bVnNfK5o7pYcLdRsHgJmA2kW4abc";

async function acceptAndSetUp(chief: Chief, key: TestKey) {
  const { cookie } = await chief.signIn(key);
  expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
  return chief.post<{ error: string }>("/api/follow/setup", { depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 }, cookie);
}

describe("no on-chain part configured", () => {
  let chief: Chief;
  const world = new World();
  let key: TestKey;
  beforeAll(async () => {
    key = await newKey();
    chief = await startChief(world, { secrets: { FOLLOW_WALLETS: key.address, FOLLOW_CHIEF_KEY: (await newChiefKey()).secret } });
  });
  afterAll(() => chief?.close());

  it("setup says plainly that the on-chain part isn't configured, and nothing is sent", async () => {
    const r = await acceptAndSetUp(chief, key);
    expect(r.status).toBe(503);
    expect(r.body.error).toBe(NO_CHAIN);
    expect(world.sent).toEqual([]);
  });
});

describe("FOLLOW_GUARD_PROGRAM set", () => {
  let chief: Chief;
  const world = new World();
  let key: TestKey;
  beforeAll(async () => {
    key = await newKey();
    chief = await startChief(world, { secrets: { FOLLOW_WALLETS: key.address, FOLLOW_CHIEF_KEY: (await newChiefKey()).secret, FOLLOW_GUARD_PROGRAM: GUARD } });
  });
  afterAll(() => chief?.close());

  it("setup goes to the real Squads part, which reads Solana for Squads' program config", async () => {
    const from = world.mark();
    const r = await acceptAndSetUp(chief, key);
    expect(r.status).not.toBe(200);
    expect(JSON.stringify(r.body)).not.toContain(NO_CHAIN);
    expect(world.since(from, "helius").map((q) => q.method)).toContain("getAccountInfo");
    expect(world.sent).toEqual([]);
  });
});
