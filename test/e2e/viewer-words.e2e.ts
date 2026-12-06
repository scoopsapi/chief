// Whose wallet the brief talks about, through the real Worker: a read-only look at a pasted wallet and an example
// wallet are someone else's ("This wallet", the facts labelled "this wallet"); the signed-in owner's own brief is theirs
// ("Your wallet"), as before. Checked on what reaches Claude (the prompt and the fact labels) and on the brief saved.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BRIEF_PROMPT, BRIEF_PROMPT_OTHER } from "../../src/core/brief";
import { SAMPLE_WALLETS } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World, type ClaudeRequest } from "./support/world";

const world = new World();
let chief: Chief;
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

/** The fact labels a brief request carried (the user message's <data> JSON). */
function labels(req: ClaudeRequest): string[] {
  const text = JSON.stringify(req.messages[0].content);
  const data = JSON.parse(JSON.parse(text).replace(/^<data>|<\/data>$/g, "")) as { facts: { label: string }[] };
  return data.facts.map((f) => f.label);
}
const lastBrief = () => world.briefRequests[world.briefRequests.length - 1];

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
      expect(world.briefRequests.length).toBe(n + 1);
      expect(lastBrief().system).toBe(BRIEF_PROMPT_OTHER);
      const l = labels(lastBrief());
      expect(l[0]).toBe("what this wallet is worth now (everything CoinGecko can price, SOL included)");
      for (const x of l) expect(x, x).not.toMatch(/\b(you|your)\b/i);
      expect(s.brief!.lines[0]).toMatch(/^This wallet is \$[\d,]+\.\d\d\.$/);
    }
  });

  it("the signed-in owner's own brief is unchanged: \"Your wallet\"", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    await chief.signInAndFirstRun(key);
    const s = await chief.waitForState(key.address, (x) => !!x.brief);
    expect(lastBrief().system).toBe(BRIEF_PROMPT);
    expect(labels(lastBrief())[0]).toBe("what your wallet is worth now (everything CoinGecko can price, SOL included)");
    expect(s.brief!.lines[0]).toMatch(/^Your wallet is \$[\d,]+\.\d\d\.$/);
  });
});
