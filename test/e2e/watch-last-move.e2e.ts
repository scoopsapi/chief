// "Watching N tokens live · last sharp move …": the move named is always one of this wallet's own tokens (Dec 8: every
// wallet showed the same "ANSEM +12% in 15 min", from one watcher-wide last move). The watcher keeps each token's last
// move and answers each wallet with the latest among its own tokens, or none; a line saved before is not shown.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";
import { addr } from "../support/wallet";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

describe("the last sharp move, per wallet", () => {
  it("two wallets on one watcher see only their own token's move; a wallet whose tokens did not move sees none", async () => {
    const w = await chief.watcher();
    const [A, B, C] = ["a", "b", "c"].map((x) => addr(`made-up watch wallet:${x}`));
    const [ma, mb, mc] = ["a", "b", "c"].map((x) => addr(`made-up watch token:${x}`));
    await w.track(A, [{ mint: ma, symbol: "AAA" }]);
    await w.track(B, [{ mint: mb, symbol: "BBB" }]);
    await w.track(C, [{ mint: mc, symbol: "CCC" }]);
    await w.simulateMove(ma, 15);
    await w.simulateMove(mb, -14);
    expect(await w.status(A)).toMatchObject({ tokens: 1, lastEvent: "AAA +15% in 15 min" });
    expect(await w.status(B)).toMatchObject({ tokens: 1, lastEvent: "BBB -14% in 15 min" });
    const c = await w.status(C);
    expect(c.tokens).toBe(1);
    expect(c.lastEvent).toBeUndefined();
    expect(c.lastEventAt).toBeUndefined();
    // A wallet holding both tokens sees the later of the two moves.
    const D = addr("made-up watch wallet:d");
    await w.track(D, [{ mint: ma, symbol: "AAA" }, { mint: mb, symbol: "BBB" }]);
    expect((await w.status(D)).lastEvent).toBe("BBB -14% in 15 min");
    // Once A no longer holds AAA, its line goes with it.
    await w.track(A, [{ mint: mc, symbol: "CCC" }]);
    expect((await w.status(A)).lastEvent).toBeUndefined();
  });

  it("a line saved before, naming another wallet's token, is not shown after the agent starts again", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    await chief.patchState(key.address, (s) => ({ ...s, watch: { tokens: 1, mode: "poll", lastEventAt: new Date().toISOString(), lastEvent: "ANSEM +12% in 15 min" } }));
    const sock = await chief.socket(key.address, cookie); // starts the agent again, which loads what was written
    try {
      // Dropped when the agent starts, and never put back from storage: the watcher's answer for this wallet has none
      // (its tokens did not move), and the count is the watcher's own for this wallet.
      const st = await chief.waitForState(key.address, (s) => !s.watch?.lastEvent);
      expect(st.watch?.lastEventAt).toBeUndefined();
      expect(st.watch?.tokens).toBeTypeOf("number");
      await new Promise((r) => setTimeout(r, 2_000));
      expect((await chief.state(key.address)).watch?.lastEvent).toBeUndefined();
    } finally {
      await sock.close(); // its closing handshake ends before afterAll stops the Worker (else: read ECONNRESET)
    }
  });
});
