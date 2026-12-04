// Which on-chain part the Worker uses: the real Squads one with the guard's address, none without it (the desk says
// so), the stand-in only for tests.
import { createSolanaRpc } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { Desk, NO_CHAIN } from "../src/core/follow/desk";
import { ACCEPT_PHRASE, ACCEPT_VERSION } from "../src/core/follow/contract";
import { FakeFollowChain } from "../src/core/follow/fakeChain";
import { pickFollowChain } from "../src/core/follow/pickChain";
import { SquadsFollowChain } from "../src/core/squads/chain";
import { FakeDeskWorld } from "./e2e/support/follow";
import { newKey } from "./e2e/support/keys";

// Never called in these tests: only built.
const rpc = createSolanaRpc("https://rpc.invalid");
const GUARD = "GuardXq9wTzE1u3bVnNfK5o7pYcLdRsHgJmA2kW4abc";

describe("the on-chain part the Worker uses", () => {
  it("is the real Squads part when FOLLOW_GUARD_PROGRAM is set", () => {
    const c = pickFollowChain({ guardProgram: GUARD }, rpc);
    expect(c).toBeInstanceOf(SquadsFollowChain);
    expect((c as SquadsFollowChain).guardProgram).toBe(GUARD);
  });
  it("is none when it is unset or not an address, and the desk says so plainly", async () => {
    expect(pickFollowChain({}, rpc)).toBeNull();
    expect(pickFollowChain({ guardProgram: "  " }, rpc)).toBeNull();
    expect(pickFollowChain({ guardProgram: "not an address!" }, rpc)).toBeNull();
    const w = await FakeDeskWorld.create();
    const desk = new Desk(new (class { m = new Map<string, string>(); get = (k: string) => this.m.get(k) ?? null; put = (k: string, v: string) => void this.m.set(k, v); })(), w, null, (await newKey()).address);
    await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
    expect(await desk.prepareSetup({ depositUsd: 10, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 })).toEqual({ status: 503, body: { error: NO_CHAIN } });
    expect(NO_CHAIN).toMatch(/isn't configured/);
  });
  it("is the stand-in only with the test-only FOLLOW_FAKE_CHAIN=1, which wins over the guard", () => {
    expect(pickFollowChain({ fake: "1" }, rpc)).toBeInstanceOf(FakeFollowChain);
    expect(pickFollowChain({ fake: "1", guardProgram: GUARD }, rpc)).toBeInstanceOf(FakeFollowChain);
    expect(pickFollowChain({ fake: "true", guardProgram: GUARD }, rpc)).toBeInstanceOf(SquadsFollowChain);
  });
});
