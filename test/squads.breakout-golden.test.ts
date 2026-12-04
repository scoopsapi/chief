// Breakout accounts must stay exactly as they are: the owner's live Breakout account runs on these permissions. This
// rebuilds a Breakout setup (all at once and step by step) and both permissions with a fixed stand-in chain, and
// compares every byte with the golden copy recorded from main c93b786, before plans were added
// (test/fixtures/squads-breakout-golden.json; GOLDEN_WRITE=1 rewrites it, which a change to Breakout must never need).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { address } from "@solana/kit";
import { DISC, encodePolicyCreation, hexOf, programConfigPda, SQUADS_PROGRAM, SquadsFollowChain, SYSTEM_PROGRAM, Writer } from "../src/core/squads";

const FIXTURE = join(import.meta.dirname, "fixtures/squads-breakout-golden.json");
const OWNER = address("6U91aKa8pmMxkJwBCfPTmUEfZi6dHe7DcFq2ALvB2tbB");
const CHIEF = address("C2aS3r6sPSVmXrLHTNdjDEpm5XjF1hKgvw2YXhk47mHR");
const GUARD = address("35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ"); // the guard deployed on mainnet
const TREASURY = address("59v2cSbCsnyaWymLnsq6TWzE6cEN5KJYNTBNrcP4smRH");

async function standIn() {
  const config = new Writer().bytes(DISC.programConfig).u128(41_000n).pubkey(SYSTEM_PROGRAM).u64(0n).pubkey(TREASURY).done();
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  const cfg = await programConfigPda();
  return {
    getAccountInfo: (a: string) => ({ send: async () => ({ value: a === cfg ? { data: [b64(config), "base64"], owner: SQUADS_PROGRAM } : null }) }),
    getMultipleAccounts: (list: string[]) => ({ send: async () => ({ value: list.map(() => null) }) }),
    getMinimumBalanceForRentExemption: () => ({ send: async () => 1_461_600n }),
    getSlot: () => ({ send: async () => 400_000_000n }),
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n } }) }),
  };
}

async function build() {
  const chain = new SquadsFollowChain({ rpc: (await standIn()) as never, guardProgram: GUARD, now: () => new Date("2026-12-04T00:00:00Z") });
  const params = { owner: OWNER, chiefKey: CHIEF, depositUsdcRaw: 20_000_000n, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 };
  const all = await chain.setup(params);
  const steps: string[] = [];
  let account = null;
  for (let step = 1; step <= 4; step++) {
    const s = await chain.setupStep({ ...params, step, account });
    account = s.account;
    steps.push(s.transaction);
  }
  const d = await chain.derive(all.account);
  return { account: all.account, setup: all.transactions, steps, stepAccount: account, buy: hexOf(encodePolicyCreation(d.buy)), sell: hexOf(encodePolicyCreation(d.sell)) };
}

describe("Breakout accounts are unchanged by plans", () => {
  it("builds the same setup, step by step and all at once, and the same two permissions, byte for byte", async () => {
    const now = JSON.parse(JSON.stringify(await build()));
    if (process.env.GOLDEN_WRITE === "1" || !existsSync(FIXTURE)) writeFileSync(FIXTURE, JSON.stringify(now, null, 2) + "\n");
    const golden = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(now.setup).toEqual(golden.setup);
    expect(now.steps).toEqual(golden.steps);
    expect(now.buy).toBe(golden.buy);
    expect(now.sell).toBe(golden.sell);
    expect(now.account).toEqual(golden.account);
    expect(now.stepAccount).toEqual(golden.stepAccount);
    expect(now.account.feature).toBeUndefined();
    expect(now.account.buyMints).toBeUndefined();
  });
});
