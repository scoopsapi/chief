// Breakout accounts must stay exactly as they are: the owner's live Breakout account runs on these permissions. This
// rebuilds a Breakout setup (all at once and step by step) and both permissions with a fixed stand-in chain, and
// compares every byte with the golden copy recorded from the Breakout setup as it was before plans were added
// (test/fixtures/squads-breakout-golden.json; GOLDEN_WRITE=1 rewrites it, which a change to Breakout must never need).
// One deliberate change since (Dec 5): steps 2 and 3 ask for 120,000 compute units instead of 60,000 (GRANT_UNITS);
// the comparison allows exactly that value to differ, in exactly those two transactions, and nothing else.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { address, getBase64Decoder, getBase64Encoder } from "@solana/kit";
import { DISC, encodePolicyCreation, GRANT_UNITS, hexOf, programConfigPda, SQUADS_PROGRAM, SquadsFollowChain, SYSTEM_PROGRAM, Writer } from "../src/core/squads";

/** The SetComputeUnitLimit instruction's data (tag 2, u32 units), as it sits in the transaction's bytes. */
const limitBytes = (units: number) => {
  const b = new Uint8Array(5);
  b[0] = 2;
  new DataView(b.buffer).setUint32(1, units, true);
  return b;
};
/** A step-2 or step-3 transaction as main built it: GRANT_UNITS put back to the 60,000 main asked for (once, exactly). */
function asMainBuiltIt(wire: string): string {
  const bytes = Uint8Array.from(getBase64Encoder().encode(wire));
  const now = limitBytes(GRANT_UNITS);
  const hits: number[] = [];
  for (let i = 0; i + now.length <= bytes.length; i++) if (now.every((x, k) => bytes[i + k] === x)) hits.push(i);
  expect(hits, "the compute limit appears once").toHaveLength(1);
  bytes.set(limitBytes(60_000), hits[0]);
  return getBase64Decoder().decode(bytes);
}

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
    const mainWay = (list: string[]) => list.map((t, i) => (i === 1 || i === 2 ? asMainBuiltIt(t) : t));
    expect(mainWay(now.setup)).toEqual(golden.setup);
    expect(mainWay(now.steps)).toEqual(golden.steps);
    expect(now.buy).toBe(golden.buy);
    expect(now.sell).toBe(golden.sell);
    expect(now.account).toEqual(golden.account);
    expect(now.stepAccount).toEqual(golden.stepAccount);
    expect(now.account.feature).toBeUndefined();
    expect(now.account.buyMints).toBeUndefined();
  });
});
