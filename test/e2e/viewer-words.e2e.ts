// Whose wallet the brief talks about, through the real Worker: a read-only look at a pasted wallet and an example
// wallet are someone else's ("This wallet", the facts labelled "this wallet"); the signed-in owner's own brief is theirs
// ("Your wallet"), as before. Since Dec 12 a brief has no line restating the total, and in this world no mover has a
// reason found: someone else's brief is empty (Claude not asked); the owner's has only its housekeeping line.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SAMPLE_WALLETS } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const world = new World();
let chief: Chief;
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

describe("the brief's words follow whose wallet it is", () => {
  it("a read-only look at a pasted wallet, and an example wallet: \"This wallet\", nothing about \"you\"", async () => {
    for (const [address, name] of [
      [(await newKey()).address, (a: string) => `peek-${a}`],
      [SAMPLE_WALLETS[0].address, (a: string) => a],
    ] as const) {
      await standardWallet(world, address);
      const n = world.briefRequests.length;
      expect((await chief.post<{ started: boolean }>("/api/peek", { address })).body.started).toBe(true);
      const s = await chief.waitForState(name(address), (x) => !!x.brief);
      // Dec 12: the brief never restates the total (the page shows it), and this world's movers have no reason found,
      // so nothing real is left: no lines, no facts, and Claude is not asked. The prompt each viewer gets is pinned in
      // brief.test.ts ("asks Claude with the other prompt").
      expect(world.briefRequests.length).toBe(n);
      expect(s.brief!.lines).toEqual([]);
      for (const f of s.brief!.facts) expect(f.label, f.label).not.toMatch(/\b(you|your)\b/i);
      expect(JSON.stringify(s.brief)).not.toMatch(/\b(you|your)\b|This wallet is \$/i);
    }
  });

  it("the signed-in owner's own brief is unchanged: \"Your wallet\"", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const n = world.briefRequests.length;
    await chief.signInAndFirstRun(key);
    const s = await chief.waitForState(key.address, (x) => !!x.brief);
    // Dec 12: the owner's own brief has one real fact here, the SOL its empty accounts hold. This world's Claude answers
    // "Your wallet is {b1}." around it: code refuses that twice (it restates the wallet as a whole), and the brief is
    // the plain housekeeping line, in the owner's own words, with no line about the total.
    expect(world.briefRequests.length).toBe(n + 2);
    expect(s.brief!.wording).toBe("template");
    expect(s.brief!.lines).toHaveLength(1);
    expect(s.brief!.lines[0]).toMatch(/^Housekeeping: [\d.]+ SOL is sitting in empty token accounts whenever you want it back\.$/);
    expect(JSON.stringify(s.brief)).not.toMatch(/(Your|This) wallet is/);
  });
});
