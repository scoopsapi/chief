// scripts/smoke-live.mjs, run against the local Worker instead of the live site: it passes on a healthy agent, and
// fails when an open card burns an unpriced token or cites a fact without call ids. Also checks it never sends a
// cookie or touches a card route.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Card } from "../../src/core/types";
import { ROOT, startChief, type Chief } from "./support/harness";
import { standardWallet } from "./support/wallets";
import { PNL_WALLET, World } from "./support/world";

const run = promisify(execFile);
let chief: Chief;
const world = new World();
const AGENT = `peek-${PNL_WALLET}`;

beforeAll(async () => {
  chief = await startChief(world);
  await standardWallet(world, PNL_WALLET);
});
afterAll(() => chief?.close());

async function smoke(env: Record<string, string> = {}) {
  try {
    const r = await run(process.execPath, [join(ROOT, "scripts/smoke-live.mjs")], { env: { ...process.env, CHIEF_URL: chief.url.origin, ...env }, timeout: 120_000 });
    return { code: 0, out: r.stdout };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

describe("scripts/smoke-live.mjs", () => {
  it("passes against a healthy deploy: health, landing, logout, a peek, its state, the receipt", async () => {
    const r = await smoke();
    expect(r.out).toContain("ok   POST /api/peek of HYe4…8WHd");
    expect(r.out).toContain("ok   agent state over the WebSocket");
    expect(r.out).toContain("ok   GET /r/{agent}/{run} (the receipt page) answers 200");
    expect(r.out).toMatch(/ok {3}no open card burns an unpriced token or cites a fact without call ids \(3 open\)/);
    expect(r.code, r.out).toBe(0);
    expect(world.requests.some((q) => q.service === "unexpected")).toBe(false);
  });

  it("fails when an open card burns a token with no price, or a fact lacks call ids", async () => {
    await chief.patchState(AGENT, (s) => {
      const reclaim = s.cards.find((c) => c.kind === "reclaim" && c.status === "open")!;
      const bad: Card = {
        ...reclaim,
        id: "bad-card",
        title: "Reclaim with an unpriced burn",
        action: { type: "close_accounts", accounts: [{ account: "11111111111111111111111111111111", mint: "So11111111111111111111111111111111111111112", program: "token", amountRaw: "5", decimals: 6, lamports: 2039280 }] },
        facts: [
          { id: "f1", label: "dust tokens with no CoinGecko price burned", value: 1, unit: "count", display: "1", callIds: ["cg-2"], asOf: s.lastRun!.startedAt },
          { id: "f2", label: "SOL returned to you", value: 0.002, unit: "sol", display: "0.002 SOL", callIds: [], asOf: s.lastRun!.startedAt },
        ],
      };
      return { ...s, cards: [bad, ...s.cards] };
    });
    const r = await smoke({ SMOKE_SKIP_PEEK: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL open reclaim card "Reclaim with an unpriced burn"');
    expect(r.out).toContain("burns 1 token(s) CoinGecko has no price for");
    expect(r.out).toContain('fact "SOL returned to you" has no call ids');
    expect(r.out).not.toContain("/api/peek");
  });
});
